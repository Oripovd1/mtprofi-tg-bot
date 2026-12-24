import type { Context } from 'grammy';
import type { ErpClient } from '../../erp/client.js';
import { formatErpDecimal } from '../../erp/format.js';
import { calculateLine } from '../../erp/pricing.js';
import type { CreateSaleResult } from '../../erp/types.js';
import {
  nextQuestion,
  type PendingSaleDraft,
  type PendingSaleStore,
} from '../../state/pending-sales.js';
import {
  composeSaleNotes,
  escapeHtml,
  formatCancelledSale,
  formatConfirmedSale,
  formatErpError,
} from '../formatters.js';
import { renderNextStep, replyTo } from '../prompts.js';

export interface CallbackHandlerDeps {
  erp: ErpClient;
  store: PendingSaleStore;
}

export function createCallbackHandler(deps: CallbackHandlerDeps) {
  return async (ctx: Context): Promise<void> => {
    const callback = ctx.callbackQuery;
    const data = callback?.data;
    if (!callback || !data) {
      return;
    }

    const parts = data.split(':');
    const action = parts[0];
    const draftId = parts[1];
    if (!action || !draftId) {
      await ctx.answerCallbackQuery({ text: "Noto'g'ri tugma ma'lumoti." });
      return;
    }

    const draft = deps.store.get(draftId);
    if (!draft) {
      await ctx.answerCallbackQuery({
        text: "So'rov muddati tugagan. Iltimos, xabarni qaytadan yuboring.",
      });
      return;
    }

    const actorName = formatActorName(callback.from);

    if (action === 'no') {
      const cancelled = deps.store.markCancelled(draft.id);
      if (!cancelled) {
        await ctx.answerCallbackQuery({ text: 'Bu sotuv allaqachon yakunlangan.' });
        return;
      }
      await answerTap(ctx, 'Bekor qilindi');
      await ctx.editMessageText(formatCancelledSale(actorName), { parse_mode: 'HTML' });
      return;
    }

    if (action === 'cl') {
      const clientId = Number(parts[2]);
      if (draft.client.status !== 'ambiguous') {
        await ctx.answerCallbackQuery({ text: 'Mijoz allaqachon tanlangan.' });
        return;
      }
      const chosen = draft.client.candidates.find((c) => c.id === clientId);
      if (!chosen) {
        await ctx.answerCallbackQuery({ text: 'Mijoz topilmadi.' });
        return;
      }
      const updated = deps.store.setClient(draft.id, chosen);
      if (!updated) {
        await ctx.answerCallbackQuery({ text: 'Bu sotuv allaqachon yakunlangan.' });
        return;
      }
      await answerTap(ctx, 'Mijoz tanlandi');
      await renderNextStep(ctx, updated, deps.store, 'edit');
      return;
    }

    if (action === 'pr') {
      const itemIndex = Number(parts[2]);
      const productId = Number(parts[3]);
      const item = draft.items[itemIndex];
      if (!item || item.resolution.status !== 'ambiguous') {
        await ctx.answerCallbackQuery({ text: 'Mahsulot allaqachon tanlangan.' });
        return;
      }
      const chosen = item.resolution.candidates.find((p) => p.id === productId);
      if (!chosen) {
        await ctx.answerCallbackQuery({ text: 'Mahsulot topilmadi.' });
        return;
      }
      if (chosen.price === null) {
        deps.store.markCancelled(draft.id);
        await answerTap(ctx, 'Narxsiz mahsulot');
        await ctx.editMessageText(
          `⚠️ Mahsulot <b>«${escapeHtml(chosen.name)}»</b> uchun ERP tizimida amaldagi narx belgilanmagan. Sotuv bekor qilindi.`,
          { parse_mode: 'HTML' },
        );
        return;
      }
      const updated = deps.store.setItemProduct(draft.id, itemIndex, chosen);
      if (!updated) {
        await ctx.answerCallbackQuery({ text: 'Bu sotuv allaqachon yakunlangan.' });
        return;
      }
      await answerTap(ctx, 'Mahsulot tanlandi');
      await renderNextStep(ctx, updated, deps.store, 'edit');
      return;
    }

    if (action === 'sp') {
      const salespersonId = Number(parts[2]);
      if (draft.salesperson.status !== 'ambiguous') {
        await ctx.answerCallbackQuery({ text: 'Sotuvchi allaqachon tanlangan.' });
        return;
      }
      const chosen = draft.salesperson.candidates.find((s) => s.id === salespersonId);
      if (!chosen) {
        await ctx.answerCallbackQuery({ text: 'Sotuvchi topilmadi.' });
        return;
      }
      const updated = deps.store.setSalesperson(draft.id, {
        status: 'resolved',
        salesperson: chosen,
      });
      if (!updated) {
        await ctx.answerCallbackQuery({ text: 'Bu sotuv allaqachon yakunlangan.' });
        return;
      }
      await answerTap(ctx, 'Sotuvchi tanlandi');
      await renderNextStep(ctx, updated, deps.store, 'edit');
      return;
    }

    if (action === 'ok') {
      await handleConfirm(ctx, draft, actorName, deps);
      return;
    }

    await ctx.answerCallbackQuery({ text: "Noma'lum amal." });
  };
}

async function handleConfirm(
  ctx: Context,
  draft: PendingSaleDraft,
  actorName: string,
  deps: CallbackHandlerDeps,
): Promise<void> {
  const locked = deps.store.acquireConfirmLock(draft.id);
  if (!locked) {
    await ctx.answerCallbackQuery({ text: 'Allaqachon qayta ishlanmoqda yoki yakunlangan.' });
    return;
  }

  if (
    nextQuestion(locked) !== 'confirm' ||
    locked.client.status !== 'resolved' ||
    locked.salesperson.status !== 'resolved'
  ) {
    deps.store.releaseConfirmLock(locked.id);
    await ctx.answerCallbackQuery({ text: "Ma'lumotlar to'liq tanlanmagan." });
    return;
  }

  await answerTap(ctx, 'ERPga yuborilmoqda...');

  const notes = composeSaleNotes(locked);
  let result: CreateSaleResult;
  try {
    result = await deps.erp.createSale({
      releaseKey: locked.releaseKey,
      clientId: locked.client.client.id,
      salespersonId: locked.salesperson.salesperson.id,
      saleDate: locked.saleDate,
      paymentMethod: 'cash',
      ...(locked.deliveryAddress ? { deliveryAddress: locked.deliveryAddress } : {}),
      ...(notes ? { notes } : {}),
      items: locked.items.map((item) => {
        if (item.resolution.status !== 'resolved') {
          throw new Error('Unreachable: item resolution verified above');
        }
        const line = calculateLine(item, item.resolution.product);
        return {
          productId: item.resolution.product.id,
          quantity: formatErpDecimal(line.quantityKg!),
          ...(line.discountPct > 0 ? { discountPct: formatErpDecimal(line.discountPct) } : {}),
        };
      }),
    });
  } catch (error) {
    deps.store.releaseConfirmLock(locked.id);
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'create_sale_failed',
        releaseKey: locked.releaseKey,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    await ctx.reply(formatErpError(error), {
      parse_mode: 'HTML',
      reply_parameters: replyTo(locked.sourceMessageId),
    });
    return;
  }

  // The sale exists from here on: a Telegram failure must not be reported as an ERP error.
  deps.store.markCompleted(locked.id, result.sale.number);
  const confirmedText = formatConfirmedSale(result.sale, actorName);
  try {
    await ctx.editMessageText(confirmedText, { parse_mode: 'HTML' });
  } catch {
    await ctx.reply(confirmedText, {
      parse_mode: 'HTML',
      reply_parameters: replyTo(locked.sourceMessageId),
    });
  }
}

/**
 * For taps that change the draft. The toast is cosmetic: letting it throw would skip the
 * work that follows, leaving stale buttons or a locked draft.
 */
async function answerTap(ctx: Context, text: string): Promise<void> {
  try {
    await ctx.answerCallbackQuery({ text });
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'callback_answer_failed',
        updateId: ctx.update.update_id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

function formatActorName(from: {
  first_name: string;
  last_name?: string;
  username?: string;
}): string {
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  if (fullName.length > 0) {
    return fullName;
  }
  return from.username ? `@${from.username}` : 'Foydalanuvchi';
}
