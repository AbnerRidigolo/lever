import { describe, expect, it } from 'vitest';

import { Browser, decodeEntities, findForm, parseForms } from '../src/drivers/http.js';

const PAGE = `
<form action="" method="POST"><input type="hidden" name="$ACTION_ID_abc"/>
<input type="hidden" name="layout" value="one-page"/><input name="name"/><select name="state"></select></form>
<form><input type="hidden" name="$ACTION_1:0" value="{&quot;id&quot;:&quot;x&quot;}"/><input type="hidden" name="productId" value="prd-0001"/></form>`;

describe('form parsing', () => {
  it('reads hidden inputs and field names of each form', () => {
    const forms = parseForms(PAGE);
    expect(forms).toHaveLength(2);
    expect(forms[0]).toEqual({
      hidden: { $ACTION_ID_abc: '', layout: 'one-page' },
      fields: ['$ACTION_ID_abc', 'layout', 'name', 'state'],
    });
    expect(findForm(PAGE, ['productId']).hidden['$ACTION_1:0']).toBe('{"id":"x"}');
    expect(() => findForm(PAGE, ['missing'])).toThrow(/no form/);
    expect(decodeEntities('&lt;a&gt; &amp; &#x27;b&#39;')).toBe("<a> & 'b'");
  });
});

describe('Browser', () => {
  it('keeps cookies across redirects and drops expired ones', async () => {
    const seen: (string | null)[] = [];
    const responses = [
      new Response(null, {
        status: 303,
        headers: [
          ['location', '/next'],
          ['set-cookie', 'uid=1; Path=/; HttpOnly; Secure'],
          ['set-cookie', 'cart=x; Path=/'],
        ],
      }),
      new Response('<p>ok</p>', {
        status: 200,
        headers: [['set-cookie', 'cart=; Max-Age=0; Path=/']],
      }),
    ];
    const browser = new Browser('http://store.test', (_url, init) => {
      seen.push(new Headers(init?.headers).get('cookie'));
      return Promise.resolve(responses.shift() ?? new Response('', { status: 404 }));
    });
    const page = await browser.submit('/form', { hidden: { a: '1' }, fields: ['a'] }, { b: '2' });
    expect(page).toEqual({ url: 'http://store.test/next', status: 200, html: '<p>ok</p>' });
    expect(seen).toEqual([null, 'uid=1; cart=x']);
    expect(browser.cookie('uid')).toBe('1');
    expect(browser.cookie('cart')).toBeUndefined();
  });

  it('fails on server errors and redirect loops', async () => {
    const failing = new Browser('http://store.test', () =>
      Promise.resolve(new Response('boom', { status: 500 })),
    );
    await expect(failing.get('/')).rejects.toThrow(/500/);
    const looping = new Browser('http://store.test', () =>
      Promise.resolve(new Response(null, { status: 302, headers: { location: '/' } })),
    );
    await expect(looping.get('/')).rejects.toThrow(/too many redirects/);
  });
});
