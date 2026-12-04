import type { Context } from 'grammy';
import type { ErpClient } from '../../erp/client.js';
import { formatReleaseKey, getSaleDateInTimezone } from '../../erp/format.js';
import {
  cyrillicToLatin,
  matchClients,
  matchProducts,
  matchSalespeople,
} from '../../erp/matcher.js';
import type { BotClient, BotProduct } from '../../erp/types.js';
import type { ReleaseExtractor } from '../../parser/extractor.js';
import type {
  DraftLineItem,
  PendingSaleDraft,
  PendingSaleStore,
  SalespersonResolution,
} from '../../state/pending-sales.js';
import { escapeHtml, formatErpError } from '../formatters.js';
import { renderNextStep } from '../prompts.js';

export interface MessageHandlerDeps {
  tz: string;
  erp: ErpClient;
  extractor: ReleaseExtractor;
  store: PendingSaleStore;
}

export function createMessageHandler(deps: MessageHandlerDeps) {
  return async (ctx: Context): Promise<void> => {
    const message = ctx.message;
    const text = message?.text?.trim();
    if (!message || !text) {
      return;
    }

    const chatId = message.chat.id;
    const replyToId = message.reply_to_message?.message_id;

    if (replyToId !== undefined) {
      const pendingDraft = deps.store.findByPromptMessage(chatId, replyToId);
      if (
        pendingDraft &&
        (pendingDraft.salesperson.status === 'missing' ||
          pendingDraft.salesperson.status === 'ambiguous')
      ) {
        await handleSalespersonReply(ctx, pendingDraft, text, deps);
        return;
      }
    }

    await handleNewGroupMessage(ctx, chatId, message.message_id, text, deps);
  };
}

async function handleSalespersonReply(
  ctx: Context,
  draft: PendingSaleDraft,
  replyText: string,
  deps: MessageHandlerDeps,
): Promise<void> {
  try {
    const salespeople = await deps.erp.getSalespeople();
    const match = matchSalespeople(replyText, salespeople);

    if (match.status === 'not_found') {
      const sent = await ctx.reply(
        `⚠️ <b>«${escapeHtml(replyText)}»</b> bo'yicha sotuvchi topilmadi.\nIltimos, sotuvchi ismini yoki emailini aniqroq yozib, <b>ushbu xabarga javob (reply)</b> bering:`,
        {
          parse_mode: 'HTML',
          reply_parameters: { message_id: ctx.message!.message_id },
        },
      );
      deps.store.attachPromptMessage(draft.id, sent.message_id);
      return;
    }

    const updated =
      match.status === 'resolved'
        ? deps.store.setSalesperson(draft.id, {
            status: 'resolved',
            salesperson: match.salesperson,
          })
        : deps.store.setSalesperson(draft.id, {
            status: 'ambiguous',
            candidates: match.candidates,
          });

    if (!updated) {
      await ctx.reply("⚠️ Ushbu so'rov muddati tugagan yoki allaqachon yakunlangan.", {
        reply_parameters: { message_id: ctx.message!.message_id },
      });
      return;
    }

    await renderNextStep(ctx, updated, deps.store, 'reply', ctx.message!.message_id);
  } catch (error) {
    await ctx.reply(formatErpError(error), {
      parse_mode: 'HTML',
      reply_parameters: { message_id: ctx.message!.message_id },
    });
  }
}

async function handleNewGroupMessage(
  ctx: Context,
  chatId: number,
  messageId: number,
  text: string,
  deps: MessageHandlerDeps,
): Promise<void> {
  const referenceDate = getSaleDateInTimezone(deps.tz);

  let extracted;
  try {
    extracted = await deps.extractor.extract(text, { referenceDate });
  } catch {
    await ctx.reply(
      "⚠️ Xabarni tahlil qilishda xatolik yuz berdi. Iltimos, birozdan so'ng qayta urinib ko'ring.",
      { reply_parameters: { message_id: messageId } },
    );
    return;
  }

  if (!extracted.isWarehouseRelease) {
    return;
  }

  if (extracted.items.length === 0) {
    await ctx.reply(
      "⚠️ Sotuv uchun mahsulot nomi va miqdori ko'rsatilmagan. Iltimos, to'liqroq yozing.",
      { reply_parameters: { message_id: messageId } },
    );
    return;
  }

  if (!extracted.clientQuery) {
    await ctx.reply("⚠️ Mijoz nomi ko'rsatilmagan. Iltimos, mijoz nomini ham yozing.", {
      reply_parameters: { message_id: messageId },
    });
    return;
  }

  try {
    const clientCandidates = await searchClientsWithFallback(deps.erp, extracted.clientQuery);
    const clientMatch = matchClients(extracted.clientQuery, clientCandidates);
    if (clientMatch.status === 'not_found') {
      await ctx.reply(
        `⚠️ Mijoz <b>«${escapeHtml(extracted.clientQuery)}»</b> ERP tizimida topilmadi. Avval ERP tizimiga mijozni kiriting.`,
        { parse_mode: 'HTML', reply_parameters: { message_id: messageId } },
      );
      return;
    }

    const itemResolutions = await Promise.all(
      extracted.items.map(async (item) => {
        const candidates = await searchProductsWithFallback(deps.erp, item.productQuery);
        return { item, match: matchProducts(item.productQuery, candidates) };
      }),
    );

    const missingProduct = itemResolutions.find((r) => r.match.status === 'not_found');
    if (missingProduct) {
      await ctx.reply(
        `⚠️ Mahsulot <b>«${escapeHtml(missingProduct.item.productQuery)}»</b> ERP tizimida topilmadi.`,
        { parse_mode: 'HTML', reply_parameters: { message_id: messageId } },
      );
      return;
    }

    const unpricedProduct = itemResolutions.find((r) => r.match.status === 'no_price');
    if (unpricedProduct && unpricedProduct.match.status === 'no_price') {
      await ctx.reply(
        `⚠️ Mahsulot <b>«${escapeHtml(unpricedProduct.match.product.name)}»</b> uchun ERP tizimida amaldagi narx belgilanmagan.`,
        { parse_mode: 'HTML', reply_parameters: { message_id: messageId } },
      );
      return;
    }

    let salespersonResolution: SalespersonResolution = { status: 'missing' };
    if (extracted.salespersonQuery) {
      const salespeople = await deps.erp.getSalespeople();
      const spMatch = matchSalespeople(extracted.salespersonQuery, salespeople);
      if (spMatch.status === 'resolved') {
        salespersonResolution = { status: 'resolved', salesperson: spMatch.salesperson };
      } else if (spMatch.status === 'ambiguous') {
        salespersonResolution = { status: 'ambiguous', candidates: spMatch.candidates };
      }
    }

    const draftItems: DraftLineItem[] = itemResolutions.map(({ item, match }) => {
      if (match.status === 'resolved') {
        return {
          productQuery: item.productQuery,
          quantity: item.quantity,
          ...(item.discountPct !== undefined ? { discountPct: item.discountPct } : {}),
          resolution: { status: 'resolved', product: match.product },
        };
      }
      if (match.status === 'ambiguous') {
        return {
          productQuery: item.productQuery,
          quantity: item.quantity,
          ...(item.discountPct !== undefined ? { discountPct: item.discountPct } : {}),
          resolution: { status: 'ambiguous', candidates: match.candidates },
        };
      }
      throw new Error(`Unexpected product match status: ${match.status}`);
    });

    const draft = deps.store.create({
      chatId,
      sourceMessageId: messageId,
      releaseKey: formatReleaseKey(chatId, messageId),
      saleDate: extracted.saleDate ?? referenceDate,
      deliveryAddress: extracted.deliveryAddress,
      notes: extracted.notes,
      client:
        clientMatch.status === 'resolved'
          ? { status: 'resolved', client: clientMatch.client }
          : { status: 'ambiguous', candidates: clientMatch.candidates },
      salesperson: salespersonResolution,
      items: draftItems,
    });

    await renderNextStep(ctx, draft, deps.store, 'reply', messageId);
  } catch (error) {
    await ctx.reply(formatErpError(error), {
      parse_mode: 'HTML',
      reply_parameters: { message_id: messageId },
    });
  }
}

async function searchClientsWithFallback(erp: ErpClient, query: string): Promise<BotClient[]> {
  const first = await erp.getClients({ search: query, pageSize: 20 });
  if (first.items.length > 0) {
    return first.items;
  }
  const transliterated = cyrillicToLatin(query);
  if (transliterated !== query) {
    const second = await erp.getClients({ search: transliterated, pageSize: 20 });
    return second.items;
  }
  return [];
}

async function searchProductsWithFallback(erp: ErpClient, query: string): Promise<BotProduct[]> {
  const first = await erp.getProducts({ search: query, pageSize: 20 });
  if (first.items.length > 0) {
    return first.items;
  }
  const transliterated = cyrillicToLatin(query);
  if (transliterated !== query) {
    const second = await erp.getProducts({ search: transliterated, pageSize: 20 });
    return second.items;
  }
  return [];
}
