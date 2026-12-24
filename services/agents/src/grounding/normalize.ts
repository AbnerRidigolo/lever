/** Longest text the verifier reads, in characters; a longer one is rejected before any regex. */
export const MAX_TEXT_LENGTH = 8_000;

/** Stands for text already explained. Never comes from the input. */
export const MASK = '\uFFFC';

/** A blank line, or a line that starts a list item, separates sentences; other breaks do not. */
const PARAGRAPH = /^[^\n]*\n(?:[^\n]*\n|$)/;
const LIST_ITEM = /(?:[-*+•]|\d{1,3}[.)]) /y;

/**
 * The text as a reader sees it, so that markup and typography cannot split a number from its
 * unit or sign: no emphasis marks, invisible characters or full-width forms, one kind of space
 * and of hyphen. Runs of whitespace become one character, which also keeps the regexes linear.
 */
export function normalizeText(text: string): string {
  return (
    text
      .normalize('NFC')
      .replaceAll(MASK, '?')
      // Full-width forms of ASCII.
      .replace(/[\uFF01-\uFF5E]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
      .replace(/\p{Cf}+/gu, '')
      .replace(/\r\n?|[\u2028\u2029]/g, '\n')
      .replace(/[\s\p{Cc}]+/gu, (run, offset: number, whole: string) => {
        if (!run.includes('\n')) return ' ';
        LIST_ITEM.lastIndex = offset + run.length;
        return PARAGRAPH.test(run) && run.split('\n').length > 2
          ? '\n'
          : LIST_ITEM.test(whole)
            ? '\n'
            : ' ';
      })
      .replace(/[\u2010\u2011\u2212\uFE63]/g, '-')
      // Between digits a mark may be a product (`2*3`): it stays and makes them unreadable.
      .replace(/[*_`]+|~~/g, (mark, offset: number, whole: string) =>
        /[\d.,]/.test(whole[offset - 1] ?? '') && /[\d.,]/.test(whole[offset + mark.length] ?? '')
          ? '*'
          : '',
      )
      // Removing marks may leave two spaces together.
      .replace(/ {2,}/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .trim()
  );
}

/** Lower case without accents, for the word lists. */
export const foldWord = (word: string): string =>
  word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
