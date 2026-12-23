"""Fixtures for clips that drive third-party programs (see record_recipes.py).

The caller prepares the programs outside the repository and points CLIP_TOOLS at the folder that holds them:
`venv/` (pytest, selenium, robotframework, apiritif, molotov), `npm/node_modules` (mocha, newman, Playwright Test, WebdriverIO),
`dotnet/`, `jars/` (JUnit console, TestNG) and the `MINIPERF_*_PATH` variables for ab, siege, tsung and Grinder.
Nothing is installed system-wide; the recorded frames show only the command and its output.
"""
from __future__ import annotations
import json, os, re
from pathlib import Path

SITE = Path(__file__).resolve().parent
LOAD_LAB = ['node', 'examples/engines/load-lab/server.mjs']         # port 8787
ITEMS = 'item\natlas\nnovel\n'


def tools():
    return Path(os.environ['CLIP_TOOLS'])


def exec_yaml(name):
    """The first YAML block of an executor reference page: what the reader saves."""
    return re.search(r'```yaml\n(.*?)```', json.loads((SITE / 'ref/executors.json').read_text())[name], re.S)[1]


def command(name):
    return json.loads((SITE / 'captures.json').read_text())['executor-' + name]['command']


def lab(name, files=None, setup=(), env=None, servers=(LOAD_LAB,), timeout=240, cwd='.'):
    name = name.removeprefix('executor-')
    body = exec_yaml(name)
    if "inspect out " in command(name):   # these clips read the results from `out`; the scenario is called books
        body = body.replace('sample', 'books') + 'settings:\n  artifactsDir: out\n'
    files = {name + '.yaml': body, 'items.csv': ITEMS, **(files or {})}
    return dict(lab=dict(files=files, servers=list(servers), setup=list(setup), env=env or {}, cwd=cwd), timeout=timeout)


def use_modules(folder='npm'):
    """Put the prepared npm packages where `./node_modules/.bin/...` resolves."""
    return [f'rm -f node_modules; ln -s {tools() / folder / "node_modules"} node_modules']


PY_TEST = '''import urllib.request


def fetch(item):
    with urllib.request.urlopen("http://127.0.0.1:8787/?item=" + item) as page:
        return page.read().decode()


def test_lookup_atlas():
    assert "<h1>Books</h1>" in fetch("atlas")


def test_lookup_novel():
    assert '<p id="item">novel</p>' in fetch("novel")


def test_checkout_is_not_selected():
    raise AssertionError("filtered out by -k lookup")
'''
ROBOT = '''*** Test Cases ***
Book lookup
    [Tags]    smoke
    ${page}=    Evaluate    __import__('urllib.request').request.urlopen('http://127.0.0.1:8787/?item=atlas').read().decode()
    Should Contain    ${page}    <h1>Books</h1>

Book lookup again
    [Tags]    smoke
    ${page}=    Evaluate    __import__('urllib.request').request.urlopen('http://127.0.0.1:8787/?item=novel').read().decode()
    Should Contain    ${page}    novel

Not selected
    [Tags]    slow
    Fail    excluded by the smoke tag
'''
MOLOTOV = '''import molotov


@molotov.scenario(weight=100)
async def lookup(session):
    async with session.get("http://127.0.0.1:8787/?item=atlas") as response:
        assert response.status == 200
        assert "<h1>Books</h1>" in await response.text()
'''
GRINDER = '''from net.grinder.script.Grinder import grinder
from net.grinder.script import Test
from net.grinder.plugin.http import HTTPRequest

lookup = Test(1, "Look up book")
request = HTTPRequest()
lookup.record(request)


class TestRunner:
    def __call__(self):
        result = request.GET("http://127.0.0.1:8787/?item=atlas")
        if result.statusCode != 200:
            grinder.statistics.forLastTest.success = 0
'''
MOCHA = r'''const assert = require('node:assert');
const http = require('node:http');

const fetchBook = item => new Promise((resolve, reject) => http.get('http://127.0.0.1:8787/?item=' + item, response => {
  let body = '';
  response.on('data', chunk => { body += chunk; });
  response.on('end', () => resolve(body));
}).on('error', reject));

describe('books', () => {
  it('looks up atlas', async () => assert.match(await fetchBook('atlas'), /<h1>Books<\/h1>/));
  it('looks up novel', async () => assert.match(await fetchBook('novel'), /<p id="item">novel<\/p>/));
});
'''
NEWMAN = json.dumps({'info': {'name': 'Books', 'schema': 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
                     'item': [{'name': 'Look up atlas', 'request': {'method': 'GET', 'url': '{{baseUrl}}/?item=atlas'},
                               'event': [{'listen': 'test', 'script': {'type': 'text/javascript', 'exec': [
                                   'pm.test("status is 200", () => pm.response.to.have.status(200));',
                                   'pm.test("heading is present", () => pm.expect(pm.response.text()).to.include("<h1>Books</h1>"));']}}]}]}, indent=2)
WDIO_SPEC = '''describe('books', () => {
  it('shows the heading', async () => {
    await browser.url('http://127.0.0.1:8787/?item=atlas');
    await expect($('h1')).toHaveText('Books');
  });
});
'''
WDIO_CONF = '''export const config = {
  runner: 'local',
  specs: ['./wdio.spec.mjs'],
  framework: 'mocha',
  reporters: [['junit', {outputDir: process.env.MINIPERF_REPORT_DIR, outputFileFormat: options => `results-${options.cid}.xml`}]],
  capabilities: [{browserName: 'chrome', 'goog:chromeOptions': {binary: process.env.SE_BROWSER_PATH, args: ['--headless=new', '--no-sandbox']},
    'wdio:chromedriverOptions': {binary: process.env.CLIP_CHROMEDRIVER}}],
  mochaOpts: {timeout: 60000},
};
'''
JUNIT_JAVA = '''import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertEquals;

public class BookTest {
  @Test void checkout() { assertEquals("paid", System.getProperty("status")); }
}
'''
TESTNG_JAVA = '''import java.io.InputStream;
import java.net.URL;
import org.testng.Assert;
import org.testng.annotations.Test;

public class BooksTest {
  @Test public void lookup() throws Exception {
    InputStream page = new URL("http://127.0.0.1:8787/?item=atlas").openStream();
    try {
      java.io.ByteArrayOutputStream body = new java.io.ByteArrayOutputStream();
      byte[] buffer = new byte[4096];
      for (int read = page.read(buffer); read >= 0; read = page.read(buffer)) body.write(buffer, 0, read);
      Assert.assertTrue(body.toString("UTF-8").contains("<h1>Books</h1>"));
    } finally {
      page.close();
    }
  }
}
'''


BOOKS_JAVA = '''import java.io.InputStream;
import java.net.URL;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.assertTrue;

public class BooksTest {
  @Test void lookup() throws Exception {
    try (InputStream page = new URL("http://127.0.0.1:8787/?item=atlas").openStream()) {
      java.io.ByteArrayOutputStream body = new java.io.ByteArrayOutputStream();
      byte[] buffer = new byte[4096];
      for (int read = page.read(buffer); read >= 0; read = page.read(buffer)) body.write(buffer, 0, read);
      assertTrue(body.toString("UTF-8").contains("<h1>Books</h1>"));
    }
  }
}
'''
PY_BOOKS = PY_TEST.replace('test_lookup_atlas', 'test_books_atlas').replace('test_lookup_novel', 'test_books_novel').replace('-k lookup', '-k books')
BRIDGE = ['node', str(SITE / 'record-bridge.mjs'), '.bridge']   # port 8000, serves ./.bridge


def remote(name, files=None, setup=()):
    """A clip whose worker is the loopback bridge above; tools resolve from its folder and PATH."""
    t = tools()
    return lab(name, files, [f'mkdir -p .bridge; ln -s {t}/npm-pw/node_modules .bridge/node_modules', *setup], servers=(LOAD_LAB, BRIDGE))


STEPS_SPEC = '''const {test, expect} = require('@playwright/test');

test('look up a book', async ({page}) => {
  await test.step('open the book page', () => page.goto('http://127.0.0.1:8787/?item=atlas'));
  await test.step('check the heading', () => expect(page.getByRole('heading', {level: 1})).toHaveText('Books'));
  await test.step('check the item', () => expect(page.locator('#item')).toHaveText('atlas'));
});
'''


def example(name):
    return (SITE.parent / 'examples' / name).read_text()


def recipes():
    t = tools()
    jars = t / 'jars'
    return {
        'executor-ab': lab('executor-ab'),
        'executor-siege': lab('executor-siege'),
        'executor-pytest': lab('executor-pytest', {'tests/test_books.py': PY_TEST}, [f'ln -s {t}/venv .venv']),
        'executor-apiritif': lab('executor-apiritif'),
        'executor-robot': lab('executor-robot', {'books.robot': ROBOT}),
        'executor-molotov': lab('executor-molotov', {'load.py': MOLOTOV}),
        'executor-grinder': lab('executor-grinder', {'workload.py': GRINDER}),
        'executor-mocha': lab('executor-mocha', {'books.test.cjs': MOCHA}, use_modules()),
        'executor-newman': lab('executor-newman', {'books.postman_collection.json': NEWMAN}, [
            'mkdir -p "$XDG_CACHE_HOME/miniperf/tools"; cp -R "$MINIPERF_NPM_CACHE" "$XDG_CACHE_HOME/miniperf/tools/npm"'], env={'XDG_CACHE_HOME': '/tmp/mp/lab/cache'}),
        'executor-playwright': lab('executor-playwright', {'books.spec.cjs': lambda: example('load-lab/books.spec.cjs')}, use_modules('npm-pw')),
        'executor-selenium': lab('executor-selenium', {'test_books.py': lambda: example('load-lab/test_books.py')}, [f'ln -s {t}/venv .venv']),
        'executor-wdio': lab('executor-wdio', {'wdio.conf.mjs': WDIO_CONF, 'wdio.spec.mjs': WDIO_SPEC}, use_modules()),
        'executor-junit': lab('executor-junit', {'BookTest.java': JUNIT_JAVA}, [f'mkdir tools; cp {jars}/junit.jar tools/junit.jar']),
        'executor-testng': lab('executor-testng', {'BooksTest.java': TESTNG_JAVA},
                               env={'CLASSPATH': ':'.join(str(j) for j in sorted(jars.glob('testng-*.jar')) + sorted(jars.glob('jcommander-*.jar')) + sorted(jars.glob('slf4j-*.jar')))}),
        'executor-nunit': lab('executor-nunit', setup=[f'cp -R {t}/dotnet-built/nunit build']),
        'executor-xunit': lab('executor-xunit', setup=[f'cp -R {t}/dotnet-built/xunit build']),
        'executor-external-results-loader': lab('executor-external-results-loader', setup=[
            'cp examples/engines/load-lab/gatling.yaml gatling.yaml',   # a finished Gatling run supplies the binary log
            'miniperf -n -q -o settings.artifactsDir=gl gatling.yaml', 'cp gl/gatling-*/results/*/simulation.log simulation.log', 'rm -rf gl gatling.yaml']),
        'executor-remote-jmeter': remote('executor-remote-jmeter', {'books.jmx': lambda: example('load-lab/books.jmx')}),
        'executor-remote-pytest': remote('executor-remote-pytest', {'tests/test_shop.py': PY_BOOKS}),
        'executor-remote-selenium': remote('executor-remote-selenium', {'test_books.py': lambda: example('load-lab/test_books.py')}),
        'executor-remote-playwright': remote('executor-remote-playwright', {'browser-tests/books.spec.cjs': STEPS_SPEC}),
        'executor-remote-junit': remote('executor-remote-junit', {'BooksTest.java': BOOKS_JAVA}, [
            f'mkdir -p tools build cls; cp {t}/jars/junit.jar tools/junit-platform-console-standalone.jar',
            'javac -nowarn -cp tools/junit-platform-console-standalone.jar -d cls BooksTest.java 2>/dev/null', 'jar cf build/books-tests.jar -C cls .']),
        # peer.mjs is the repository's own bookstore plus a ServerAgent-protocol fixture on port 8790
        'example-monitoring-three-sources-yaml': dict(lab=dict(cwd='examples/integrations/monitoring', servers=[['node', 'examples/integrations/monitoring/peer.mjs']]), timeout=90),
        # A scripted person: Chrome opens on a virtual display (CLIP_DISPLAY), the click arrives as real X input.
        'cmd-record': dict(lab=dict(servers=[['node', 'examples/api/journey/server.mjs'], [str(t / 'venv/bin/python'), '-I', str(SITE / 'record-click.py'), os.environ.get('CLIP_DISPLAY', ':99')]]),
                           timeout=90),
        'example-load-lab-selenium-yaml': dict(lab=dict(cwd='examples/engines/load-lab', servers=[LOAD_LAB], setup=[f'ln -s {t}/venv .venv']), timeout=240),
        'example-load-lab-playwright-yaml': dict(lab=dict(cwd='examples/engines/load-lab', servers=[LOAD_LAB], setup=use_modules('npm-pw')), timeout=240),
    }
