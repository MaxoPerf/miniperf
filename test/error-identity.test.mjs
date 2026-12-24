// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stableLabelCatalogId,errorSignature} from '../dist/error-identity.js';
test('labels and normalized error signatures match established wire examples', () => {
  assert.equal(stableLabelCatalogId('checkout'),'lbl-25ec792990');
  const cases = [
    ['503','Service Unavailable','503 Service Unavailable'],
    ['500','id 3f2504e0-4f89-11d3-9a0c-0305e82c3301','500 id <uuid>'],
    ['401','bad token for a.b+c@example.co.uk','401 bad token for <email>'],
    ['401','https://admin:s3cret@api.example.com/v1/items?x=1','401 https://<redacted>@api.example.com/<path>?<query>'],
    ['404','Not Found for url: /api/products/blue-shirt','404 Not Found for url: /<path>'],
    ['401','login failed sessionId=abc123XYZ','401 login failed sessionId=<redacted>'],
    ['503','status.find.is(200), but actually found 503','503 status.find.is(<n>), but actually found 503'],
    ['500','<password>secret</password>','500 <password><redacted></password>'],
    ['404','\u001b[31mBad\u001b[0m response 123','404 Bad response <n>'],
  ];
  for(const [code, message, expected] of cases) assert.equal(errorSignature(code,message),expected);
});
