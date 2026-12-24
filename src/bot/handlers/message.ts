import type { Context } from 'grammy';
import type { ErpClient } from '../../erp/client.js';
import { fetchAll } from '../../erp/catalog.js';
import { formatReleaseKey, getSaleDateInTimezone } from '../../erp/format.js';
import {
  catalogProductMatches,
  cyrillicToLatin,
  exactClientMatches,
  exactProductMatches,
  matchClients,
  matchProducts,
  matchSalespeople,
  type ClientMatchResult,
} from '../../erp/matcher.js';
import { calculateLine, parseQuantityReply } from '../../erp/pricing.js';
import type { BotClient, BotProduct } from '../../erp/types.js';
import type { ReleaseExtractor } from '../../parser/extractor.js';
import type { CatalogResolver } from '../../parser/resolver.js';
import {
  nextQuestion,
  type DraftLineItem,
  type PendingSaleDraft,
  type PendingSaleStore,
  type SalespersonResolution,
} from '../../state/pending-sales.js';
import { escapeHtml, formatErpError } from '../formatters.js';
import { quantityReplyExample, renderNextStep, replyTo } from '../prompts.js';

export interface MessageHandlerDeps {
  tz: string;
  erp: ErpClient;
  extractor: ReleaseExtractor;
  store: PendingSaleStore;
  resolver: CatalogResolver;
  salespersonByTelegramId: ReadonlyMap<number, string>;
}

const PARSE_ERROR_TEXT =
  "⚠️ Xabarni tahlil qilishda xatolik yuz berdi. Iltimos, birozdan so'ng qayta urinib ko'ring.";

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
      const itemIndex = deps.store.getQuantityPromptItem(chatId, replyToId);
      if (pendingDraft && itemIndex !== undefined) {
        await handleQuantityReply(ctx, pendingDraft, itemIndex, text, deps);
        return;
      }
      if (pendingDraft && nextQuestion(pendingDraft) === 'salesperson') {
        await handleSalespersonReply(ctx, pendingDraft, text, deps);
        return;
      }
    }

    await handleNewGroupMessage(ctx, chatId, message.message_id, message.from?.id, text, deps);
  };
}

async function handleQuantityReply(
  ctx: Context,
  draft: PendingSaleDraft,
  itemIndex: number,
  replyText: string,
  deps: MessageHandlerDeps,
): Promise<void> {
  const messageId = ctx.message!.message_id;
  const item = draft.items[itemIndex];
  if (
    !item ||
    item.resolution.status !== 'resolved' ||
    draft.status === 'completed' ||
    draft.status === 'cancelled'
  ) {
    await replyDraftClosed(ctx);
    return;
  }

  const { product } = item.resolution;
  if (calculateLine(item, product).quantityKg !== null) {
    await ctx.reply(
      `ℹ️ <b>«${escapeHtml(item.productQuery)}»</b> miqdori allaqachon kiritilgan, o'zgartirilmadi.`,
      { parse_mode: 'HTML', reply_parameters: replyTo(messageId) },
    );
    return;
  }

  const parsed = parseQuantityReply(replyText);
  const needsKg = parsed?.unit === 'pcs' && product.packSize === null;
  if (!parsed || needsKg) {
    const problem = needsKg
      ? `⚠️ <b>${escapeHtml(product.name)}</b> mahsulotida qadoq hajmi ko'rsatilmagan. Miqdorni kg da yozing.`
      : '⚠️ Miqdorni tushunmadim.';
    const sent = await ctx.reply(
      `${problem} Ushbu xabarga javob bering: masalan ${quantityReplyExample(product)}.`,
      { parse_mode: 'HTML', reply_parameters: replyTo(messageId) },
    );
    deps.store.attachPromptMessage(draft.id, sent.message_id, itemIndex);
    return;
  }

  const updated = deps.store.setItemQuantity(draft.id, itemIndex, parsed.quantity, parsed.unit);
  if (!updated) {
    await replyDraftClosed(ctx);
    return;
  }
  await renderNextStep(ctx, updated, deps.store, 'reply', messageId);
}

async function replyDraftClosed(ctx: Context): Promise<void> {
  await ctx.reply("⚠️ Ushbu so'rov muddati tugagan yoki allaqachon yakunlangan.", {
    reply_parameters: replyTo(ctx.message!.message_id),
  });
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
          reply_parameters: replyTo(ctx.message!.message_id),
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
        reply_parameters: replyTo(ctx.message!.message_id),
      });
      return;
    }

    await renderNextStep(ctx, updated, deps.store, 'reply', ctx.message!.message_id);
  } catch (error) {
    await ctx.reply(formatErpError(error), {
      parse_mode: 'HTML',
      reply_parameters: replyTo(ctx.message!.message_id),
    });
  }
}

async function handleNewGroupMessage(
  ctx: Context,
  chatId: number,
  messageId: number,
  senderId: number | undefined,
  text: string,
  deps: MessageHandlerDeps,
): Promise<void> {
  const referenceDate = getSaleDateInTimezone(deps.tz);

  let extracted;
  try {
    extracted = await deps.extractor.extract(text, { referenceDate });
  } catch (error) {
    logFailure('extraction_failed', error);
    await ctx.reply(PARSE_ERROR_TEXT, { reply_parameters: replyTo(messageId) });
    return;
  }

  if (!extracted.isWarehouseRelease) {
    return;
  }

  if (extracted.items.length === 0) {
    await ctx.reply(
      "⚠️ Sotuv uchun mahsulot nomi va miqdori ko'rsatilmagan. Iltimos, to'liqroq yozing.",
      { reply_parameters: replyTo(messageId) },
    );
    return;
  }

  if (!extracted.clientQuery) {
    await ctx.reply("⚠️ Mijoz nomi ko'rsatilmagan. Iltimos, mijoz nomini ham yozing.", {
      reply_parameters: replyTo(messageId),
    });
    return;
  }

  try {
    const clientQuery = extracted.clientQuery;
    let clientCandidates = exactClientMatches(
      clientQuery,
      await searchClientsWithFallback(deps.erp, clientQuery),
    );
    const productCandidates = await Promise.all(
      extracted.items.map(async (item) =>
        exactProductMatches(
          item.productQuery,
          await searchProductsWithFallback(deps.erp, item.productQuery),
        ),
      ),
    );

    const needsClient = clientCandidates.length === 0;
    let openProducts = productCandidates.flatMap((found, i) => (found.length === 0 ? [i] : []));
    let clientGuessed = false;
    if (needsClient || openProducts.length > 0) {
      const [clients, products] = await Promise.all([
        needsClient ? fetchAll((p) => deps.erp.getClients(p)) : Promise.resolve([]),
        openProducts.length > 0 ? fetchAll((p) => deps.erp.getProducts(p)) : Promise.resolve([]),
      ]);
      openProducts.forEach((itemIndex) => {
        productCandidates[itemIndex] = catalogProductMatches(
          extracted.items[itemIndex]!.productQuery,
          products,
        );
      });
      openProducts = openProducts.filter((i) => productCandidates[i]!.length === 0);

      if (needsClient || openProducts.length > 0) {
        let resolved;
        try {
          resolved = await deps.resolver.resolve({
            clientQuery: needsClient ? clientQuery : null,
            productQueries: openProducts.map((i) => extracted.items[i]!.productQuery),
            clients,
            products: openProducts.length > 0 ? products : [],
          });
        } catch (error) {
          logFailure('resolver_failed', error);
          await ctx.reply(PARSE_ERROR_TEXT, { reply_parameters: replyTo(messageId) });
          return;
        }
        if (needsClient) {
          clientCandidates = clients.filter((c) => resolved.clientIds.includes(c.id));
          clientGuessed = clientCandidates.length > 0;
        }
        openProducts.forEach((itemIndex, position) => {
          const ids = resolved.productIds[position] ?? [];
          productCandidates[itemIndex] = products.filter((p) => ids.includes(p.id));
        });
      }
    }

    // A client the model picked is only a suggestion: someone has to tap it.
    const clientMatch: ClientMatchResult = clientGuessed
      ? { status: 'ambiguous', candidates: clientCandidates }
      : matchClients(clientQuery, clientCandidates);
    if (clientMatch.status === 'not_found') {
      await ctx.reply(
        `⚠️ Mijoz <b>«${escapeHtml(clientQuery)}»</b> ERP tizimida topilmadi. Avval ERP tizimiga mijozni kiriting.`,
        { parse_mode: 'HTML', reply_parameters: replyTo(messageId) },
      );
      return;
    }

    const itemResolutions = extracted.items.map((item, i) => ({
      item,
      match: matchProducts(item.productQuery, productCandidates[i] ?? []),
    }));

    const missingProduct = itemResolutions.find((r) => r.match.status === 'not_found');
    if (missingProduct) {
      await ctx.reply(
        `⚠️ Mahsulot <b>«${escapeHtml(missingProduct.item.productQuery)}»</b> ERP tizimida topilmadi.`,
        { parse_mode: 'HTML', reply_parameters: replyTo(messageId) },
      );
      return;
    }

    const unpricedProduct = itemResolutions.find((r) => r.match.status === 'no_price');
    if (unpricedProduct && unpricedProduct.match.status === 'no_price') {
      await ctx.reply(
        `⚠️ Mahsulot <b>«${escapeHtml(unpricedProduct.match.product.name)}»</b> uchun ERP tizimida amaldagi narx belgilanmagan.`,
        { parse_mode: 'HTML', reply_parameters: replyTo(messageId) },
      );
      return;
    }

    const salespersonResolution = await resolveSalesperson(
      extracted.salespersonQuery,
      senderId,
      deps,
    );

    const draftItems: DraftLineItem[] = itemResolutions.map(({ item, match }) => {
      const line = {
        productQuery: item.productQuery,
        quantity: item.quantity,
        unit: item.unit,
        unitPrice: item.unitPrice,
        priceUnit: item.priceUnit ?? item.unit ?? 'kg',
        ...(item.discountPct !== undefined ? { discountPct: item.discountPct } : {}),
      };
      if (match.status === 'resolved') {
        return { ...line, resolution: { status: 'resolved', product: match.product } };
      }
      if (match.status === 'ambiguous') {
        return { ...line, resolution: { status: 'ambiguous', candidates: match.candidates } };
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
      paymentNote: extracted.paymentNote,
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
      reply_parameters: replyTo(messageId),
    });
  }
}

/** Logs the error name only: its message may quote the chat text or the model payload. */
function logFailure(event: string, error: unknown): void {
  console.error(
    JSON.stringify({
      level: 'error',
      event,
      error: error instanceof Error ? error.name : 'UnknownError',
    }),
  );
}

async function resolveSalesperson(
  query: string | null,
  senderId: number | undefined,
  deps: MessageHandlerDeps,
): Promise<SalespersonResolution> {
  const defaultEmail =
    senderId === undefined ? undefined : deps.salespersonByTelegramId.get(senderId);
  if (!query && !defaultEmail) {
    return { status: 'missing' };
  }
  const salespeople = await deps.erp.getSalespeople();
  if (query) {
    const match = matchSalespeople(query, salespeople);
    if (match.status === 'resolved') {
      return { status: 'resolved', salesperson: match.salesperson };
    }
    if (match.status === 'ambiguous') {
      return { status: 'ambiguous', candidates: match.candidates };
    }
    return { status: 'missing' };
  }
  const own = salespeople.find((s) => s.email.toLowerCase() === defaultEmail);
  return own ? { status: 'resolved', salesperson: own } : { status: 'missing' };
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
