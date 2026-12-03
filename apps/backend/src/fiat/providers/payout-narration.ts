/**
 * The narration on the recipient's bank alert. Nigerian banks cut it short and
 * reject unusual characters, so it is kept plain and brief.
 */
export function payoutNarration(note: string | undefined): string {
  const plain = (note ?? '')
    .replace(/[^A-Za-z0-9 .,'&()/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NARRATION_MAX)
    .trim();
  return plain || 'Prydd transfer';
}

const NARRATION_MAX = 60;
