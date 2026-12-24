import { describe, expect, it } from 'vitest';
import {
  InMemoryPendingSaleStore,
  nextQuestion,
  type NewPendingDraft,
} from '../../src/state/pending-sales.js';

function makeDraft(overrides: Partial<NewPendingDraft> = {}): NewPendingDraft {
  return {
    chatId: -1001234567890,
    sourceMessageId: 42,
    releaseKey: '-1001234567890:42',
    saleDate: '2026-12-05',
    deliveryAddress: null,
    notes: null,
    paymentNote: null,
    client: {
      status: 'resolved',
      client: {
        id: 12,
        name: 'Aziz Karimov',
        companyName: 'Karimov Foods',
        phone: null,
        address: null,
      },
    },
    salesperson: {
      status: 'resolved',
      salesperson: { id: 4, email: 'sardor@mtprofi.uz' },
    },
    items: [
      {
        productQuery: 'MP-26',
        quantity: 10,
        unit: 'kg',
        unitPrice: null,
        priceUnit: 'kg',
        resolution: {
          status: 'resolved',
          product: {
            id: 57,
            name: 'Milk powder 26%',
            sku: 'MP-26',
            manufacturer: null,
            unit: { id: 1, code: 'kg', name: 'kg' },
            packSize: '25.00',
            packPrice: '1250000.00',
            price: '50000.00',
          },
        },
      },
    ],
    ...overrides,
  };
}

describe('InMemoryPendingSaleStore', () => {
  it('creates, retrieves, and maps prompt messages to drafts', () => {
    const now = 1_000_000;
    const store = new InMemoryPendingSaleStore({ ttlMs: 24 * 60 * 60 * 1000, nowFn: () => now });

    const draft = store.create(makeDraft({ salesperson: { status: 'missing' } }));
    store.attachPromptMessage(draft.id, 999);

    expect(store.get(draft.id)?.status).toBe('awaiting_input');
    expect(store.findByPromptMessage(-1001234567890, 999)?.id).toBe(draft.id);
    expect(draft.id.length).toBeLessThanOrEqual(16);
  });

  it('waits for a missing quantity and flags an identical draft', () => {
    const store = new InMemoryPendingSaleStore();
    const open = makeDraft();
    open.items[0]!.quantity = null;
    const draft = store.create(open);
    expect(draft.status).toBe('awaiting_input');
    expect(nextQuestion(draft)).toBe('quantity');

    expect(store.setItemQuantity(draft.id, 0, 10, 'kg')?.status).toBe('ready');
    expect(store.hasDuplicate(draft.id)).toBe(false);

    const other = store.create(makeDraft());
    expect(store.hasDuplicate(other.id)).toBe(true);
    store.markCancelled(draft.id);
    expect(store.hasDuplicate(other.id)).toBe(false);
  });

  it('enforces single Confirm lock and allows release on error', () => {
    const store = new InMemoryPendingSaleStore();
    const draft = store.create(makeDraft());

    expect(draft.status).toBe('ready');

    const lock1 = store.acquireConfirmLock(draft.id);
    const lock2 = store.acquireConfirmLock(draft.id);
    expect(lock1?.id).toBe(draft.id);
    expect(lock2).toBeNull();

    store.releaseConfirmLock(draft.id);
    const lock3 = store.acquireConfirmLock(draft.id);
    expect(lock3?.id).toBe(draft.id);

    store.markCompleted(draft.id, 'SAL-2026-0042');
    expect(store.acquireConfirmLock(draft.id)).toBeNull();
    expect(store.markCancelled(draft.id)).toBe(false);
  });

  it('marks ready drafts cancelled and blocks further Confirm', () => {
    const store = new InMemoryPendingSaleStore();
    const draft = store.create(makeDraft());

    expect(store.markCancelled(draft.id)).toBe(true);
    expect(store.get(draft.id)?.status).toBe('cancelled');
    expect(store.acquireConfirmLock(draft.id)).toBeNull();
  });

  it('expires drafts after TTL', () => {
    let now = 1_000_000;
    const ttlMs = 60_000;
    const store = new InMemoryPendingSaleStore({ ttlMs, nowFn: () => now });

    const draft = store.create(makeDraft());
    store.attachPromptMessage(draft.id, 555);
    expect(store.get(draft.id)).not.toBeNull();

    now += ttlMs + 1;
    expect(store.get(draft.id)).toBeNull();
    expect(store.findByPromptMessage(-1001234567890, 555)).toBeNull();
  });
});
