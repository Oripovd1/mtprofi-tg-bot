import { InlineKeyboard, type Context } from 'grammy';
import type { PendingSaleDraft, PendingSaleStore } from '../state/pending-sales.js';
import { escapeHtml, formatSaleSummary } from './formatters.js';

export type RenderMode = 'reply' | 'edit';

/** `reply_parameters` for every reply: still send if the quoted message no longer exists. */
export function replyTo(messageId: number) {
  return { message_id: messageId, allow_sending_without_reply: true };
}

export interface NextPromptPayload {
  text: string;
  replyMarkup: InlineKeyboard;
}

export function buildNextPrompt(draft: PendingSaleDraft): NextPromptPayload {
  if (draft.client.status === 'ambiguous') {
    const keyboard = new InlineKeyboard();
    for (const client of draft.client.candidates) {
      const label = client.companyName ? `${client.name} (${client.companyName})` : client.name;
      keyboard.text(truncateLabel(label, 48), `cl:${draft.id}:${client.id}`).row();
    }
    keyboard.text('❌ Bekor qilish', `no:${draft.id}`);
    return {
      text: '👤 <b>Bir nechta mijoz topildi. Keraklisini tanlang:</b>',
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
      notes: draft.notes,
      items: draft.items.map((item) => {
        if (item.resolution.status !== 'resolved') {
          throw new Error('Unreachable: item resolution verified above');
        }
        return {
          product: item.resolution.product,
          quantity: item.quantity,
          ...(item.discountPct !== undefined ? { discountPct: item.discountPct } : {}),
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
  const { text, replyMarkup } = buildNextPrompt(draft);

  if (mode === 'edit') {
    await ctx.editMessageText(text, {
      parse_mode: 'HTML',
      reply_markup: replyMarkup,
    });
    return;
  }

  const sent = await ctx.reply(text, {
    parse_mode: 'HTML',
    reply_markup: replyMarkup,
    ...(replyToMessageId !== undefined ? { reply_parameters: replyTo(replyToMessageId) } : {}),
  });
  store.attachPromptMessage(draft.id, sent.message_id);
}

function truncateLabel(text: string, maxLen: number): string {
  if (text.length <= maxLen) {
    return text;
  }
  return `${text.slice(0, maxLen - 1)}…`;
}
