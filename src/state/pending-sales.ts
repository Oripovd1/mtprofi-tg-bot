import { randomBytes } from 'node:crypto';
import { calculateLine, type LineInput, type UnitKind } from '../erp/pricing.js';
import type { BotClient, BotProduct, Salesperson } from '../erp/types.js';

export type ClientResolution =
  { status: 'resolved'; client: BotClient } | { status: 'ambiguous'; candidates: BotClient[] };

export type SalespersonResolution =
  | { status: 'resolved'; salesperson: Salesperson }
  | { status: 'ambiguous'; candidates: Salesperson[] }
  | { status: 'missing' };

export type ItemProductResolution =
  { status: 'resolved'; product: BotProduct } | { status: 'ambiguous'; candidates: BotProduct[] };

export interface DraftLineItem extends LineInput {
  productQuery: string;
  resolution: ItemProductResolution;
}

export type NextQuestion = 'client' | 'product' | 'quantity' | 'salesperson' | 'confirm';

export function openQuantityIndex(items: DraftLineItem[]): number {
  return items.findIndex(
    (item) =>
      item.resolution.status === 'resolved' &&
      calculateLine(item, item.resolution.product).quantityKg === null,
  );
}

export function nextQuestion(
  draft: Pick<NewPendingDraft, 'client' | 'salesperson' | 'items'>,
): NextQuestion {
  if (draft.client.status !== 'resolved') return 'client';
  if (draft.items.some((item) => item.resolution.status !== 'resolved')) return 'product';
  if (openQuantityIndex(draft.items) !== -1) return 'quantity';
  if (draft.salesperson.status !== 'resolved') return 'salesperson';
  return 'confirm';
}

export type DraftStatus = 'awaiting_input' | 'ready' | 'confirming' | 'completed' | 'cancelled';

export interface NewPendingDraft {
  chatId: number;
  sourceMessageId: number;
  releaseKey: string;
  saleDate: string;
  deliveryAddress: string | null;
  notes: string | null;
  paymentNote: string | null;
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
  /** `quantityItemIndex` marks the message as asking for that item's quantity. */
  attachPromptMessage(draftId: string, promptMessageId: number, quantityItemIndex?: number): void;
  findByPromptMessage(chatId: number, promptMessageId: number): PendingSaleDraft | null;
  getQuantityPromptItem(chatId: number, promptMessageId: number): number | undefined;
  setClient(draftId: string, client: BotClient): PendingSaleDraft | null;
  setSalesperson(draftId: string, resolution: SalespersonResolution): PendingSaleDraft | null;
  setItemProduct(draftId: string, itemIndex: number, product: BotProduct): PendingSaleDraft | null;
  setItemQuantity(
    draftId: string,
    itemIndex: number,
    quantity: number,
    unit: UnitKind,
  ): PendingSaleDraft | null;
  hasDuplicate(draftId: string): boolean;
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
  private readonly quantityPrompts = new Map<string, number>();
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

  attachPromptMessage(draftId: string, promptMessageId: number, quantityItemIndex?: number): void {
    const draft = this.get(draftId);
    if (!draft) {
      return;
    }
    draft.promptMessageIds.push(promptMessageId);
    const key = promptKey(draft.chatId, promptMessageId);
    this.promptIndex.set(key, draft.id);
    if (quantityItemIndex !== undefined) {
      this.quantityPrompts.set(key, quantityItemIndex);
    }
  }

  getQuantityPromptItem(chatId: number, promptMessageId: number): number | undefined {
    return this.quantityPrompts.get(promptKey(chatId, promptMessageId));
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

  setItemQuantity(
    draftId: string,
    itemIndex: number,
    quantity: number,
    unit: UnitKind,
  ): PendingSaleDraft | null {
    const draft = this.get(draftId);
    const item = draft?.items[itemIndex];
    if (!draft || !item || draft.status === 'completed' || draft.status === 'cancelled') {
      return null;
    }
    item.quantity = quantity;
    item.unit = unit;
    draft.status = isFullyResolved(draft) ? 'ready' : 'awaiting_input';
    return draft;
  }

  hasDuplicate(draftId: string): boolean {
    const draft = this.get(draftId);
    const signature = draft && saleSignature(draft);
    if (!draft || !signature) {
      return false;
    }
    return [...this.drafts.values()].some(
      (other) =>
        other.id !== draft.id &&
        other.status !== 'cancelled' &&
        !this.isExpired(other) &&
        saleSignature(other) === signature,
    );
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
      const key = promptKey(draft.chatId, msgId);
      this.promptIndex.delete(key);
      this.quantityPrompts.delete(key);
    }
  }
}

function isFullyResolved(
  draft: Pick<NewPendingDraft, 'client' | 'salesperson' | 'items'>,
): boolean {
  return nextQuestion(draft) === 'confirm';
}

function saleSignature(draft: PendingSaleDraft): string | null {
  if (draft.client.status !== 'resolved') {
    return null;
  }
  const lines: string[] = [];
  for (const item of draft.items) {
    if (item.resolution.status !== 'resolved') {
      return null;
    }
    const { quantityKg } = calculateLine(item, item.resolution.product);
    if (quantityKg === null) {
      return null;
    }
    lines.push(`${item.resolution.product.id}x${quantityKg}`);
  }
  return `${draft.chatId}|${draft.client.client.id}|${draft.saleDate}|${lines.sort().join(',')}`;
}

function promptKey(chatId: number, messageId: number): string {
  return `${chatId}:${messageId}`;
}
