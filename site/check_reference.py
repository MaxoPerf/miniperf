"""Check published reference rows against declarations independently of reference.py."""
from functools import cache
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess

import markdown


class TableRows(HTMLParser):
    """Several keys can share one row. Only IDs in the first column define it."""
    def __init__(self, html):
        super().__init__()
        self.rows = {}
        self.cell = None
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.anchors, self.cells = [], []
        elif tag == 'td':
            self.cell = []
        elif tag == 'a' and self.cell is not None and not self.cells and 'id' in dict(attrs):
            self.anchors.append(dict(attrs)['id'])

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag == 'td':
            self.cells.append(' '.join(''.join(self.cell).split()))
            self.cell = None
        elif tag == 'tr':
            for anchor in self.anchors:
                assert anchor not in self.rows, f'Duplicate table anchor #{anchor}'
                self.rows[anchor] = self.cells


def paired_rows(page, source, html):
    agent = TableRows(markdown.markdown(source, extensions=['tables','fenced_code'])).rows
    reader = TableRows(html).rows
    for anchor in agent.keys() | reader.keys():
        assert agent.get(anchor) == reader.get(anchor), (page, anchor, agent.get(anchor), reader.get(anchor))
    return reader


def check_option(command, flag, definition, aliases, cells):
    name, takes, purpose = cells
    expected = '--' + flag
    switches = set() if command == 'browser serve' else {'-' + flag}
    if 'short' in definition:
        switches.add('-' + definition['short'])
        expected += ' or -' + definition['short']
    assert expected == name and set(aliases) == switches, (command, flag, name, aliases)
    kind = {'boolean':'Boolean switch', 'string':'String'}[definition['type']]
    if definition.get('multiple'):
        kind += ' · repeatable'
    assert takes == kind, (command, flag, kind, takes)
    if 'default' in definition:
        value = re.escape(definition['default'])
        assert re.search(rf'(?<!\S){value} \(default\)|\bDefaults to {value}\.(?: |$)', purpose), (command, flag, purpose)
    if (command, flag) == ('record', 'output'):
        assert purpose.startswith('Required'), (command, flag, purpose)
    if (command, flag) == ('plan compile run', 'frozen'):
        assert 'MINIPERF_FROZEN=1' in purpose and 'without recompiling' in purpose, purpose


def check_action(name, alias, aliases, cells, timeout):
    assert set(aliases) == ({alias, 'step.'+name, 'step.'+alias} - {name}), (name, aliases)
    for spelling in {name, alias}:
        assert re.search(rf'(?<![\w-]){re.escape(spelling)}(?![\w-])', cells[0]), (spelling, cells)
    if name == 'assertText':
        assert 'expected string' in cells[1], cells
        assert f'timeout overrides browser.timeout (default {timeout})' in cells[1], cells


def verify_reference(site, search, api, schema):
    @cache
    def rows(page):
        path = site / page
        return paired_rows(page, path.with_suffix('.md').read_text(), path.read_text())

    def row(entry):
        page, anchor = entry['href'].split('#')
        table = rows(page)
        assert anchor == entry['anchor'] and anchor in table, entry['href']
        return table[anchor]

    options = {(r['topic'],r['title']):r for r in search if 'parent' in r and r['format']=='CLI'}
    # These defaults are applied after parseArgs. Read the actual fallback operands.
    defaults = {}
    for command, flag, file in [
        ('init', 'url', 'journey/starter'), ('record', 'browser', 'journey/record'),
        ('project import-mcp', 'from', 'journey/import-mcp'), ('project tools try', 'args', 'journey/tool-workbench'),
        ('cloud', 'mode', 'journey/cloud-run'), ('cloud', 'expiry', 'services/maxoperf-reports')
    ]:
        source = Path('src', file+'.ts').read_text()
        match = re.search(rf"""(?:values|v|request)\.{flag}\s*\?\?\s*['"]([^'"]+)['"]""", source)
        assert match, (command, flag)
        defaults[command,flag] = {'default':match[1]}
    for command, flags in api['registry'].items():
        for flag, definition in flags.items():
            entry = options['miniperf '+command, '--'+flag]
            check_option(command, flag, definition | defaults.get((command,flag), {}), entry['aliases'], row(entry))

    # Resolve omitted project and session options offline. No browser launch.
    name, timeout = json.loads(subprocess.check_output(['node','--input-type=module','-e',"""
        import {browserConfiguration} from './dist/journey/project.js';
        import {validateBrowser} from './dist/journey/browser.js';
        const {name,options} = browserConfiguration({},{});
        console.log(JSON.stringify([name, validateBrowser(name,options).timeout / 1000 + 's']));
    """], text=True))
    fields = {(r['source'], r['title']):r for r in search if 'parent' in r and r['format']=='Journey YAML'}
    for action, alias in api['actions'].items():
        page = 'browser' if action in api['browserActions'] else 'journey'
        entry = fields['reference/'+page, action]
        check_action(action, alias, entry['aliases'], row(entry), timeout)

    browser = next(node for node in schema['$defs']['browser']['anyOf'] if 'properties' in node)
    headless = re.search(r'config\.headless\s*\?\?\s*(true|false)', Path('src/journey/browser.ts').read_text())
    assert headless, 'Check the local browser launch default'
    expected = {'object':'mapping','boolean':'boolean','array':'string list','string':'strings?'}
    for field, definition in browser['properties'].items():
        if '-' in field:
            continue
        entry = fields['reference/browser','browser.'+field]
        cells = row(entry)
        for key in browser['properties']:
            if key.replace('-', '').lower() == field.lower():
                assert 'browser.'+key in [entry['title'], *entry['aliases']], (key, entry)
                assert key in re.findall(r'[\w-]+', cells[0]), (key, cells)
        kind = definition.get('type')
        if field == 'headless':
            assert cells[2].startswith(f'Defaults to {headless[1]} for local launches.'), cells
        if field == 'name':
            assert cells[1] == 'string' and cells[2].startswith(name+' by default.'), cells
        elif field == 'timeout':
            assert cells[1] == 'duration' and cells[2].startswith(f'Defaults to {timeout}.'), cells
        elif field == 'frameOrigin':
            assert kind == 'string' and 'origin' in cells[1], cells
        else:
            assert re.search(r'\b'+expected[kind]+r'$', cells[1]), cells
    runtime = schema['$defs']['ai']['then']['properties']['action']
    cells = row(fields['reference/intent','ai.action'])
    assert cells[1].lower().startswith(runtime['type']+' or '), cells
    assert f"Defaults to {runtime['default']} only in runtime mode." in cells[2], cells
