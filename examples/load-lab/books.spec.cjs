const {test, expect} = require('@playwright/test');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

// This fixture has one unquoted column and exactly two data rows.
const [header, first, second, ...extra] = readFileSync(join(__dirname, 'items.csv'), 'utf8')
  .trim().split(/\r?\n/);
if (header !== 'item' || !first || !second || extra.length) {
  throw new Error('Expected an item column and two rows in items.csv');
}

async function checkBook(page, item) {
  const url = new URL('http://127.0.0.1:8787/');
  url.searchParams.set('item', item);
  await page.goto(url.href);
  await expect(page.getByRole('heading', {level: 1})).toHaveText('Books');
  await expect(page.locator('#item')).toHaveText(item);
}

// Isolated cases must have distinct declaration locations.
test(`first book: ${first}`, async ({page}) => checkBook(page, first));
test(`second book: ${second}`, async ({page}) => checkBook(page, second));
