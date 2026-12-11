import http from 'k6/http';

function request(name, params = {}) {
  http.get(__ENV.TARGET + '/' + name, {tags:{name}, ...params});
}
export function setup() { request('setup'); }
export default function () {
  request('success');
  request('unavailable');
  request('accepted', {responseCallback:http.expectedStatuses(418)});
}
export function teardown() { request('teardown'); }
