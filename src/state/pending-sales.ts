import { randomBytes } from 'node:crypto';
import type { BotClient, BotProduct, Salesperson } from '../erp/types.js';

export type ClientResolution =
  { status: 'resolved'; client: BotClient } | { status: 'ambiguous'; candidates: BotClient[] };

export type SalespersonResolution =
  | { status: 'resolved'; salesperson: Salesperson }
  | { status: 'ambiguous'; candidates: Salesperson[] }
  | { status: 'missing' };

export type ItemProductResolution =
  { status: 'resolved'; product: BotProduct } | { status: 'ambiguous'; candidates: BotProduct[] };

export interface DraftLineItem {
  productQuery: string;
  quantity: number;
  discountPct?: number;
  resolution: ItemProductResolution;
}

export type DraftStatus = 'awaiting_input' | 'ready' | 'confirming' | 'completed' | 'cancelled';

export interface NewPendingDraft {
  chatId: number;
  sourceMessageId: number;
  releaseKey: string;
  saleDate: string;
  deliveryAddress: string | null;
  notes: string | null;
  client: ClientResolution;
  salesperson: SalespersonResolution;
  items: DraftLineItem[];
}

export interface PendingSaleDraft extends NewPendingDraft {
  id: string;
  status: DraftStatus;
  createdAt: number;
  promptMessageIds: number[];
  confirmedSaleNumber?: string;
}

export interface PendingSaleStore {
  create(input: NewPendingDraft): PendingSaleDraft;
  get(draftId: string): PendingSaleDraft | null;
  attachPromptMessage(draftId: string, promptMessageId: number): void;
  findByPromptMessage(chatId: number, promptMessageId: number): PendingSaleDraft | null;
  setClient(draftId: string, client: BotClient): PendingSaleDraft | null;
  setSalesperson(draftId: string, resolution: SalespersonResolution): PendingSaleDraft | null;
  setItemProduct(draftId: string, itemIndex: number, product: BotProduct): PendingSaleDraft | null;
  acquireConfirmLock(draftId: string): PendingSaleDraft | null;
  releaseConfirmLock(draftId: string): void;
  markCompleted(draftId: string, saleNumber: string): void;
  markCancelled(draftId: string): boolean;
}

export interface InMemoryPendingSaleStoreOptions {
  ttlMs?: number;
  nowFn?: () => number;
}

export class InMemoryPendingSaleStore implements PendingSaleStore {
  private readonly drafts = new Map<string, PendingSaleDraft>();
  private readonly promptIndex = new Map<string, string>();
  private readonly ttlMs: number;
  private readonly nowFn: () => number;

  constructor(options: InMemoryPendingSaleStoreOptions = {}) {
    this.ttlMs = options.ttlMs ?? 24 * 60 * 60 * 1000;
    this.nowFn = options.nowFn ?? Date.now;
  }

  create(input: NewPendingDraft): PendingSaleDraft {
    this.pruneExpired();

    // 6 bytes -> 8-char base64url keeps inline callback_data well within Telegram's 64-byte limit.
    const id = randomBytes(6).toString('base64url');
    const draft: PendingSaleDraft = {
      ...input,
      id,
      status: isFullyResolved(input) ? 'ready' : 'awaiting_input',
      createdAt: this.nowFn(),
      promptMessageIds: [],
    };
    this.drafts.set(id, draft);
    return draft;
  }

  get(draftId: string): PendingSaleDraft | null {
    const draft = this.drafts.get(draftId);
    if (!draft) {
      return null;
    }
    if (this.isExpired(draft)) {
      this.deleteDraft(draft);
      return null;
    }
    return draft;
  }

  attachPromptMessage(draftId: string, promptMessageId: number): void {
    const draft = this.get(draftId);
    if (!draft) {
      return;
    }
    draft.promptMessageIds.push(promptMessageId);
    this.promptIndex.set(promptKey(draft.chatId, promptMessageId), draft.id);
  }

  findByPromptMessage(chatId: number, promptMessageId: number): PendingSaleDraft | null {
    const draftId = this.promptIndex.get(promptKey(chatId, promptMessageId));
    if (!draftId) {
      return null;
    }
    return this.get(draftId);
  }

  setClient(draftId: string, client: BotClient): PendingSaleDraft | null {
    const draft = this.get(draftId);
    if (!draft || draft.status === 'completed' || draft.status === 'cancelled') {
      return null;
    }
    draft.client = { status: 'resolved', client };
    draft.status = isFullyResolved(draft) ? 'ready' : 'awaiting_input';
    return draft;
  }

  setSalesperson(draftId: string, resolution: SalespersonResolution): PendingSaleDraft | null {
    const draft = this.get(draftId);
    if (!draft || draft.status === 'completed' || draft.status === 'cancelled') {
      return null;
    }
    draft.salesperson = resolution;
    draft.status = isFullyResolved(draft) ? 'ready' : 'awaiting_input';
    return draft;
  }

  setItemProduct(draftId: string, itemIndex: number, product: BotProduct): PendingSaleDraft | null {
    const draft = this.get(draftId);
    if (!draft || draft.status === 'completed' || draft.status === 'cancelled') {
      return null;
    }
    const item = draft.items[itemIndex];
    if (!item) {
      return null;
    }
    item.resolution = { status: 'resolved', product };
    draft.status = isFullyResolved(draft) ? 'ready' : 'awaiting_input';
    return draft;
  }

  acquireConfirmLock(draftId: string): PendingSaleDraft | null {
    const draft = this.get(draftId);
    if (!draft || draft.status !== 'ready') {
      return null;
    }
    draft.status = 'confirming';
    return draft;
  }

  releaseConfirmLock(draftId: string): void {
    const draft = this.get(draftId);
    if (draft && draft.status === 'confirming') {
      draft.status = isFullyResolved(draft) ? 'ready' : 'awaiting_input';
    }
  }

  markCompleted(draftId: string, saleNumber: string): void {
    const draft = this.get(draftId);
    if (!draft) {
      return;
    }
    draft.status = 'completed';
    draft.confirmedSaleNumber = saleNumber;
  }

  markCancelled(draftId: string): boolean {
    const draft = this.get(draftId);
    if (!draft || (draft.status !== 'awaiting_input' && draft.status !== 'ready')) {
      return false;
    }
    draft.status = 'cancelled';
    return true;
  }

  private isExpired(draft: PendingSaleDraft): boolean {
    return this.nowFn() - draft.createdAt > this.ttlMs;
  }

  private pruneExpired(): void {
    for (const draft of this.drafts.values()) {
      if (this.isExpired(draft)) {
        this.deleteDraft(draft);
      }
    }
  }

  private deleteDraft(draft: PendingSaleDraft): void {
    this.drafts.delete(draft.id);
    for (const msgId of draft.promptMessageIds) {
      this.promptIndex.delete(promptKey(draft.chatId, msgId));
    }
  }
}

function isFullyResolved(
  draft: Pick<NewPendingDraft, 'client' | 'salesperson' | 'items'>,
): boolean {
  if (draft.client.status !== 'resolved') {
    return false;
  }
  if (draft.salesperson.status !== 'resolved') {
    return false;
  }
  return draft.items.every((item) => item.resolution.status === 'resolved');
}

function promptKey(chatId: number, messageId: number): string {
  return `${chatId}:${messageId}`;
}
