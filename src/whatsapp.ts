// WhatsApp needs a country code without "+". Ten-digit numbers are taken as Indian.
export function whatsappNumber(mobile: string) {
  const digits = mobile.replace(/\D/g, '');
  if (mobile.trim().startsWith('+')) return digits;
  const local = digits.replace(/^0+/, '');
  return local.length === 10 ? '91' + local : local;
}

export const whatsappLink = (mobile: string, text: string) => `https://wa.me/${whatsappNumber(mobile)}?text=${encodeURIComponent(text)}`;
