import { InlineKeyboard, type Context } from 'grammy';
import { calculateLine } from '../erp/pricing.js';
import type { BotProduct } from '../erp/types.js';
import {
  openQuantityIndex,
  type PendingSaleDraft,
  type PendingSaleStore,
} from '../state/pending-sales.js';
import { composeSaleNotes, escapeHtml, formatSaleSummary } from './formatters.js';

export type RenderMode = 'reply' | 'edit';

/** `reply_parameters` for every reply: still send if the quoted message no longer exists. */
export function replyTo(messageId: number) {
  return { message_id: messageId, allow_sending_without_reply: true };
}

export interface NextPromptPayload {
  text: string;
  replyMarkup: InlineKeyboard;
  /** Set when the prompt asks for this item's quantity. */
  quantityItemIndex?: number;
}

export function quantityReplyExample(product: Pick<BotProduct, 'packSize'>): string {
  return product.packSize === null
    ? '<code>300 кг</code>'
    : '<code>300 кг</code> yoki <code>3 шт</code>';
}

export function buildNextPrompt(draft: PendingSaleDraft, isDuplicate = false): NextPromptPayload {
  if (draft.client.status === 'ambiguous') {
    const keyboard = new InlineKeyboard();
    for (const client of draft.client.candidates) {
      const label = client.companyName ? `${client.name} (${client.companyName})` : client.name;
      keyboard.text(truncateLabel(label, 48), `cl:${draft.id}:${client.id}`).row();
    }
    keyboard.text('❌ Bekor qilish', `no:${draft.id}`);
    return {
      text:
        draft.client.candidates.length === 1
          ? '👤 <b>Mijozni tasdiqlang:</b>'
          : '👤 <b>Bir nechta mijoz topildi. Keraklisini tanlang:</b>',
      replyMarkup: keyboard,
    };
  }

  const ambiguousItemIndex = draft.items.findIndex(
    (item) => item.resolution.status === 'ambiguous',
  );
  if (ambiguousItemIndex !== -1) {
    const item = draft.items[ambiguousItemIndex];
    if (item && item.resolution.status === 'ambiguous') {
      const keyboard = new InlineKeyboard();
      for (const product of item.resolution.candidates) {
        const sku = product.sku ? ` [${product.sku}]` : '';
        const priceTag = product.price ? ` — ${product.price}` : ' — narxsiz';
        keyboard
          .text(
            truncateLabel(`${product.name}${sku}${priceTag}`, 56),
            `pr:${draft.id}:${ambiguousItemIndex}:${product.id}`,
          )
          .row();
      }
      keyboard.text('❌ Bekor qilish', `no:${draft.id}`);
      return {
        text: `📦 <b>«${escapeHtml(item.productQuery)}» uchun mahsulotni tanlang:</b>`,
        replyMarkup: keyboard,
      };
    }
  }

  const openIndex = openQuantityIndex(draft.items);
  const open = draft.items[openIndex];
  if (
    draft.items.every((item) => item.resolution.status === 'resolved') &&
    open?.resolution.status === 'resolved'
  ) {
    const { product } = open.resolution;
    return {
      text: [
        `⚖️ <b>«${escapeHtml(open.productQuery)}» (${escapeHtml(product.name)}) miqdori nechchi?</b>`,
        ...(product.packSize === null
          ? ["Bu mahsulotda qadoq hajmi ko'rsatilmagan, miqdorni kg da yozing."]
          : []),
        `Ushbu xabarga <b>javob (reply)</b> qaytaring: masalan ${quantityReplyExample(product)}.`,
      ].join('\n'),
      replyMarkup: new InlineKeyboard().text('❌ Bekor qilish', `no:${draft.id}`),
      quantityItemIndex: openIndex,
    };
  }

  if (draft.salesperson.status === 'ambiguous') {
    const keyboard = new InlineKeyboard();
    for (const person of draft.salesperson.candidates) {
      keyboard.text(truncateLabel(person.email, 48), `sp:${draft.id}:${person.id}`).row();
    }
    keyboard.text('❌ Bekor qilish', `no:${draft.id}`);
    return {
      text: '🧑‍💼 <b>Bir nechta sotuvchi topildi. Keraklisini tanlang:</b>',
      replyMarkup: keyboard,
    };
  }

  if (draft.salesperson.status === 'missing') {
    const keyboard = new InlineKeyboard().text('❌ Bekor qilish', `no:${draft.id}`);
    return {
      text: [
        "🧑‍💼 <b>Sotuvchi ko'rsatilmagan.</b>",
        'Iltimos, sotuvchi ismini (yoki emailini) yozib, <b>ushbu xabarga javob (reply)</b> qaytaring:',
      ].join('\n'),
      replyMarkup: keyboard,
    };
  }

  if (
    draft.client.status === 'resolved' &&
    draft.salesperson.status === 'resolved' &&
    draft.items.every((item) => item.resolution.status === 'resolved')
  ) {
    const keyboard = new InlineKeyboard()
      .text('✅ Tasdiqlash', `ok:${draft.id}`)
      .text('❌ Bekor qilish', `no:${draft.id}`);

    const summary = formatSaleSummary({
      client: draft.client.client,
      salesperson: draft.salesperson.salesperson,
      saleDate: draft.saleDate,
      deliveryAddress: draft.deliveryAddress,
      notes: composeSaleNotes(draft),
      isDuplicate,
      items: draft.items.map((item) => {
        if (item.resolution.status !== 'resolved') {
          throw new Error('Unreachable: item resolution verified above');
        }
        const product = item.resolution.product;
        const line = calculateLine(item, product);
        return {
          product,
          quantity: line.quantityKg!,
          discountPct: line.discountPct,
          chat: {
            query: item.productQuery,
            pieces: item.unit === 'pcs' ? item.quantity : null,
            unitPrice: item.unitPrice,
            priceUnit: item.priceUnit,
            erpPrice: line.erpPrice,
            ...(line.warning ? { warning: line.warning } : {}),
          },
        };
      }),
    });

    return {
      text: summary,
      replyMarkup: keyboard,
    };
  }

  throw new Error(`Invalid draft state for ${draft.id}`);
}

export async function renderNextStep(
  ctx: Context,
  draft: PendingSaleDraft,
  store: PendingSaleStore,
  mode: RenderMode,
  replyToMessageId?: number,
): Promise<void> {
  const { text, replyMarkup, quantityItemIndex } = buildNextPrompt(
    draft,
    store.hasDuplicate(draft.id),
  );

  if (mode === 'edit') {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
    const editedId = ctx.callbackQuery?.message?.message_id;
    if (editedId !== undefined) {
      store.attachPromptMessage(draft.id, editedId, quantityItemIndex);
    }
    return;
  }

  const sent = await ctx.reply(text, {
    parse_mode: 'HTML',
    reply_markup: replyMarkup,
    ...(replyToMessageId !== undefined ? { reply_parameters: replyTo(replyToMessageId) } : {}),
  });
  store.attachPromptMessage(draft.id, sent.message_id, quantityItemIndex);
}

function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) {
    return text;
  }
  return `${text.slice(0, maxLen - 1)}…`;
}
