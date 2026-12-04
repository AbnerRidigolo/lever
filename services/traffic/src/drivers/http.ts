// Minimal browser for the store mode (plan-traffic, D1 b): a cookie jar, redirects followed by
// hand so every Set-Cookie is kept, and form parsing for progressively enhanced Server Actions
// (the HTML form a browser without JavaScript submits).

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const ENTITIES: Record<string, string> = {
  '&quot;': '"',
  '&#x27;': "'",
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&',
};

export function decodeEntities(value: string): string {
  return value.replace(/&(?:quot|#x27|#39|lt|gt|amp);/g, (entity) => ENTITIES[entity] ?? entity);
}

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match?.[1] === undefined ? undefined : decodeEntities(match[1]);
}

/** A form of the page: its hidden inputs (with values) and the names of every field. */
export interface HtmlForm {
  hidden: Record<string, string>;
  fields: string[];
}

export function parseForms(html: string): HtmlForm[] {
  const forms: HtmlForm[] = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const body = match[1] ?? '';
    const form: HtmlForm = { hidden: {}, fields: [] };
    for (const tag of body.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)) {
      const name = attribute(tag[0], 'name');
      if (name === undefined) continue;
      form.fields.push(name);
      if (attribute(tag[0], 'type') === 'hidden')
        form.hidden[name] = attribute(tag[0], 'value') ?? '';
    }
    forms.push(form);
  }
  return forms;
}

/** The form that has every one of `fields`; throws when the page has none. */
export function findForm(html: string, fields: readonly string[]): HtmlForm {
  const form = parseForms(html).find((candidate) =>
    fields.every((field) => candidate.fields.includes(field)),
  );
  if (form === undefined) throw new Error(`no form with fields ${fields.join(', ')}`);
  return form;
}

export interface Page {
  url: string;
  status: number;
  html: string;
}

/** One visitor: its own cookies, nothing shared with other visitors. */
export class Browser {
  private readonly cookies = new Map<string, string>();

  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  cookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  get(path: string): Promise<Page> {
    return this.request(path, { method: 'GET' });
  }

  /** Submits `form` (its hidden inputs plus `values`) as multipart, like a browser without JS. */
  submit(path: string, form: HtmlForm, values: Record<string, string>): Promise<Page> {
    const body = new FormData();
    for (const [name, value] of Object.entries({ ...form.hidden, ...values })) {
      body.append(name, value);
    }
    return this.request(path, { method: 'POST', body });
  }

  private async request(path: string, init: RequestInit, hops = 0): Promise<Page> {
    const url = new URL(path, this.baseUrl).toString();
    const headers = new Headers(init.headers);
    if (this.cookies.size > 0) {
      headers.set(
        'cookie',
        [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      );
    }
    const response = await this.fetchImpl(url, { ...init, headers, redirect: 'manual' });
    for (const line of response.headers.getSetCookie()) this.store(line);
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel();
      if (hops >= 5) throw new Error(`too many redirects at ${url}`);
      return this.request(location, { method: 'GET' }, hops + 1);
    }
    const html = await response.text();
    if (response.status >= 500)
      throw new Error(`store answered ${String(response.status)} at ${url}`);
    return { url, status: response.status, html };
  }

  private store(line: string): void {
    const [pair = '', ...attributes] = line.split(';');
    const separator = pair.indexOf('=');
    if (separator <= 0) return;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    const expired = attributes.some((attr) => {
      const [key = '', raw = ''] = attr.split('=');
      const k = key.trim().toLowerCase();
      return (
        (k === 'max-age' && Number(raw) <= 0) || (k === 'expires' && Date.parse(raw) < Date.now())
      );
    });
    if (expired || value === '') this.cookies.delete(name);
    else this.cookies.set(name, value);
  }
}
