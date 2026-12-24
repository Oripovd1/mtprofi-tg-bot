import { ErpApiError } from '../erp/client.js';
import type { LineInput } from '../erp/pricing.js';
import type { BotClient, BotProduct, BotSale, Salesperson } from '../erp/types.js';

export interface SummaryLineItem {
  product: BotProduct;
  quantity: number;
  discountPct?: number;
  chat?: {
    query: string;
    pieces: number | null;
    unitPrice: number | null;
    priceUnit: 'kg' | 'pcs';
    erpPrice: number | null;
    warning?: 'higher' | 'too_low';
  };
}

export function composeSaleNotes(input: {
  notes: string | null;
  paymentNote: string | null;
  items: Array<Pick<LineInput, 'unitPrice' | 'priceUnit'> & { productQuery: string }>;
}): string | null {
  const prices = input.items
    .filter((item) => item.unitPrice !== null)
    .map((i) => `${i.productQuery} ${i.unitPrice}/${i.priceUnit === 'pcs' ? 'шт' : 'кг'}`);
  const parts = [
    input.notes,
    input.paymentNote ? `To'lov: ${input.paymentNote}` : null,
    prices.length > 0 ? `Xabardagi narxlar: ${prices.join('; ')}` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join('\n') : null;
}

export interface SaleSummaryInput {
  isDuplicate?: boolean;
  client: BotClient;
  salesperson: Salesperson;
  saleDate: string;
  deliveryAddress: string | null;
  notes: string | null;
  items: SummaryLineItem[];
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatMoneyDisplay(amount: number | string): string {
  const num = typeof amount === 'string' ? Number(amount) : amount;
  if (!Number.isFinite(num)) {
    return String(amount);
  }
  const fixed = num.toFixed(2);
  const [intPart = '0', decPart = '00'] = fixed.split('.');
  const spacedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${spacedInt}.${decPart}`;
}

export function formatSaleSummary(input: SaleSummaryInput): string {
  const clientLabel = input.client.companyName
    ? `${escapeHtml(input.client.name)} (${escapeHtml(input.client.companyName)})`
    : escapeHtml(input.client.name);

  let estimatedTotal = 0;
  const lineStrings = input.items.map((item, idx) => {
    const unitPrice = Number(item.product.price ?? '0');
    const discount = item.discountPct ?? 0;
    const lineTotal = unitPrice * item.quantity * (1 - discount / 100);
    estimatedTotal += lineTotal;

    const unitLabel = item.product.unit?.code ? ` ${escapeHtml(item.product.unit.code)}` : '';
    const skuLabel = item.product.sku ? ` [${escapeHtml(item.product.sku)}]` : '';
    const discountLabel = discount > 0 ? ` (-${discount}%)` : '';

    let chatLines = '';
    if (item.chat) {
      const unit = item.chat.priceUnit === 'pcs' ? 'dona' : 'kg';
      const pieces = item.chat.pieces !== null ? ` · ${item.chat.pieces} dona` : '';
      chatLines += `\n   ✍️ «${escapeHtml(item.chat.query)}»${pieces}`;
      if (item.chat.unitPrice !== null) {
        const erp =
          item.chat.erpPrice !== null ? formatMoneyDisplay(item.chat.erpPrice) : "noma'lum";
        chatLines += `\n   Xabarda: ${formatMoneyDisplay(item.chat.unitPrice)}/${unit} · ERP: ${erp}/${unit}`;
      }
      if (item.chat.warning === 'higher') {
        chatLines += "\n   ⚠️ Xabardagi narx ERP narxidan yuqori, ERP narxi qo'llanadi.";
      }
      if (item.chat.warning === 'too_low') {
        chatLines += "\n   ⚠️ Narx farqi 20% dan katta, chegirma qo'llanmadi.";
      }
    }

    return `${idx + 1}. <b>${escapeHtml(item.product.name)}</b>${skuLabel}\n   ${item.quantity.toFixed(2)}${unitLabel} × ${formatMoneyDisplay(unitPrice)}${discountLabel} = <b>${formatMoneyDisplay(lineTotal)}</b>${chatLines}`;
  });

  const lines = [
    '📦 <b>Sotuvni tasdiqlash</b>',
    '',
    `👤 <b>Mijoz:</b> ${clientLabel}`,
    `🧑‍💼 <b>Sotuvchi:</b> ${escapeHtml(input.salesperson.email)}`,
    `📅 <b>Sana:</b> ${escapeHtml(input.saleDate)}`,
    "💵 <b>To'lov turi:</b> Naqd (cash)",
  ];

  if (input.deliveryAddress) {
    lines.push(`🚚 <b>Yetkazish manzili:</b> ${escapeHtml(input.deliveryAddress)}`);
  }
  if (input.notes) {
    lines.push(`📝 <b>Izoh:</b> ${escapeHtml(input.notes)}`);
  }

  if (input.isDuplicate) {
    lines.push("⚠️ <b>Diqqat:</b> xuddi shunday so'rov allaqachon mavjud.");
  }

  lines.push(
    '',
    '<b>Mahsulotlar:</b>',
    ...lineStrings,
    '',
    `💰 <b>Jami:</b> ${formatMoneyDisplay(estimatedTotal)}`,
  );

  return lines.join('\n');
}

export function formatConfirmedSale(sale: BotSale, confirmedByName: string): string {
  const clientLabel = sale.client.companyName
    ? `${escapeHtml(sale.client.name)} (${escapeHtml(sale.client.companyName)})`
    : escapeHtml(sale.client.name);

  return [
    '✅ <b>Sotuv ERP tizimida yaratildi</b>',
    '',
    `🧾 <b>Raqam:</b> <code>${escapeHtml(sale.number)}</code>`,
    `👤 <b>Mijoz:</b> ${clientLabel}`,
    `🧑‍💼 <b>Sotuvchi:</b> ${escapeHtml(sale.salesperson.email)}`,
    `💰 <b>Jami:</b> ${formatMoneyDisplay(sale.total)}`,
    `✔️ <b>Tasdiqladi:</b> ${escapeHtml(confirmedByName)}`,
  ].join('\n');
}

export function formatCancelledSale(cancelledByName: string): string {
  return `❌ <b>Sotuv bekor qilindi</b> (${escapeHtml(cancelledByName)} tomonidan).`;
}

export function formatErpError(error: unknown): string {
  if (!(error instanceof ErpApiError)) {
    return "⚠️ ERP tizimi bilan bog'lanishda kutilmagan xatolik yuz berdi. Iltimos, qayta urinib ko'ring.";
  }

  if (error.statusCode === 401) {
    return "🔒 ERP tizimi tokeni noto'g'ri yoki bekor qilingan (401). Administratorga murojaat qiling.";
  }

  const productIds = Array.isArray(error.params?.productIds)
    ? (error.params.productIds as unknown[]).map(String).join(', ')
    : undefined;

  switch (error.code) {
    case 'invalid_input':
      return `⚠️ Ma'lumot formati noto'g'ri (<code>invalid_input</code>): ${escapeHtml(error.message)}.`;
    case 'not_allowed':
      return '⛔ ERP so‘roviga ruxsat berilmadi (<code>not_allowed</code>). Texnik sozlamani tekshiring.';
    case 'client_not_found':
      return '⚠️ Mijoz ERP tizimida topilmadi (<code>client_not_found</code>). Avval ERPga kiriting.';
    case 'user_not_found':
      return '⚠️ Sotuvchi ERP tizimida topilmadi (<code>user_not_found</code>).';
    case 'product_not_found':
      return `⚠️ Mahsulot ERP tizimida topilmadi (<code>product_not_found</code>${productIds ? `: ID ${escapeHtml(productIds)}` : ''}).`;
    case 'product_inactive':
      return `⚠️ Mahsulot ERP tizimida nofaol (<code>product_inactive</code>${productIds ? `: ID ${escapeHtml(productIds)}` : ''}).`;
    case 'product_no_price':
      return `⚠️ Mahsulot uchun amaldagi narx belgilanmagan (<code>product_no_price</code>${productIds ? `: ID ${escapeHtml(productIds)}` : ''}).`;
    case 'salesperson_not_seller': {
      const sp = error.params?.salesperson as { email?: unknown } | undefined;
      const email = typeof sp?.email === 'string' ? sp.email : undefined;
      return `⚠️ Tanlangan xodim sotish huquqiga ega emas (<code>salesperson_not_seller</code>${email ? `: ${escapeHtml(email)}` : ''}).`;
    }
    case 'sale_numbers_exhausted':
      return '⛔ Joriy yil uchun sotuv raqamlari tugagan (<code>sale_numbers_exhausted</code>). ERP jamoasiga murojaat qiling.';
    default:
      if (error.statusCode >= 500) {
        return '⚠️ ERP serverida vaqtinchalik xatolik yuz berdi. Birozdan so‘ng qayta urinib ko‘ring.';
      }
      return `⚠️ ERP xatoligi (${error.statusCode}): ${escapeHtml(error.message)}`;
  }
}
