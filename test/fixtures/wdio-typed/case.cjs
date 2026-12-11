const assert = require('node:assert/strict');

describe('browser cases', function () {
  it('same title', async function () {
    await browser.url(process.env.CASE_ORIGIN + '/pass');
    assert.equal(await browser.getTitle(), 'pass');
  });
  it('same title', async function () {
    await browser.url(process.env.CASE_ORIGIN + '/node');
    assert.equal(await browser.getTitle(), 'expected title');
  });
  it('same title', async function () {
    await browser.url(process.env.CASE_ORIGIN + '/matcher');
    await expect(browser).toHaveTitle('expected title', {wait:10,interval:5});
  });
  if (process.env.CASE_GROUP === 'mixed') it('same title', async function () {
    await browser.url(process.env.CASE_ORIGIN + '/other');
    throw new Error('AssertionError appears in this unrelated diagnostic');
  });
});
