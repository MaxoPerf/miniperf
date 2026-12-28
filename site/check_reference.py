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
        match = re.search(rf"""(?:(?:values|v|request|options)\.{flag}\s*\?\?\s*|localURL=)['"]([^'"]+)['"]""", source)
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
    # The generated tables may agree even when both outputs are wrong.
    generated = {}
    for section_name in ('journey', 'browser', 'intent'):
        page = f'library/ref-{section_name}.html'
        source = (site / page).with_suffix('.md').read_text()
        section = source.partition('## Additional schema fields')[2]
        assert '| Field | Type | Requirement |' in section, page
        for anchor in re.findall(r'<a id="([^"]+)"></a>', section):
            generated[page+'#'+anchor] = rows(page)[anchor]
    upload = re.search(r"contentType\s*=\s*'([^']+)'", Path('src/journey/api-native-plan.ts').read_text())
    assert upload, 'Check the multipart content type default'
    check_schema_rows(schema, fields.values(), generated, {'request.upload.contentType':upload[1]})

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
    runtime = next(branch['then']['properties']['action'] for branch in schema['$defs']['ai']['anyOf'] if 'then' in branch)
    cells = row(fields['reference/intent','ai.action'])
    assert cells[1].lower().startswith(runtime['type']+' or '), cells
    assert f"Defaults to {runtime['default']} only in runtime mode." in cells[2], cells


def declared_fields(schema):
    """Read each definition once. Traverse both real spellings through all branches."""
    def walk(node, prefix):
        if not isinstance(node, dict):
            return
        required = set(node.get('required', []))
        # A required key with two spellings has one required alternative for each spelling.
        for rule in node.get('allOf', []):
            alternatives = [key for branch in rule.get('anyOf', []) for key in branch.get('required', [])]
            if len({key.replace('-', '').lower() for key in alternatives}) == 1:
                required.update(alternatives)
        for key, field in node.get('properties', {}).items():
            path = prefix + key
            yield path, field, key in required
            yield from walk(field, path + '.')
        for choice in ('anyOf', 'oneOf', 'allOf', 'prefixItems'):
            for branch in node.get(choice, []):
                yield from walk(branch, prefix)
        for branch in ('else', 'then'):
            yield from walk(node.get(branch), prefix)
        yield from walk(node.get('items'), prefix)
        yield from walk(node.get('additionalProperties'), prefix + '<name>.')

    yield from walk(schema, '')
    for name, node in schema['$defs'].items():
        # Server is the only named object documented under its containing map.
        yield from walk(node, 'mcp.servers.<name>.' if name == 'server' else name + '.')


def declared_type(field):
    """The type column must include every alternative and documented bound."""
    if '$ref' in field:
        return field['$ref'].rsplit('/', 1)[1]
    if 'prefixItems' in field:
        return 'list of ' + ', '.join(map(declared_type, field['prefixItems']))
    if 'enum' in field:
        return ' or '.join(map(str, field['enum']))
    if 'const' in field:
        return str(field['const'])
    alternatives = field.get('oneOf', field.get('anyOf', []))
    if alternatives:
        return ' or '.join(dict.fromkeys(declared_type(branch) for branch in alternatives))
    kind = field.get('type', 'See runtime rules')
    if isinstance(kind, list):
        kind = ' or '.join(kind)
    if kind == 'array' and 'items' in field:
        kind += ' of ' + declared_type(field['items'])
    constraints = {'minimum':'min', 'maximum':'max', 'exclusiveMinimum':'greater than',
                   'minLength':'min length', 'maxLength':'max length', 'minItems':'min items', 'maxItems':'max items'}
    return ', '.join([kind, *(f'{label} {field[key]}' for key, label in constraints.items() if key in field)])


def check_schema_rows(schema, entries, generated, defaults):
    by_link = {e['href']:e for e in entries}
    paths = {term for e in entries for term in [e['title'], *e['aliases']]}
    declarations = {}
    spellings = {}
    for path, field, required in declared_fields(schema):
        if path.startswith('step.') and path not in paths:
            path = path.removeprefix('step.')
        assert path in paths, f'Missing Journey path {path}'
        # A field can recur in several branches. Its table documents the first form.
        declarations.setdefault(path, (field, required))
        spellings.setdefault(path.replace('-', '').lower(), set()).add(path)

    for link, cells in generated.items():
        assert link in by_link, f'Unindexed schema field {link}'
        entry = by_link[link]
        path = entry['title']
        assert path in declarations and '-' not in path, (link, path)
        field, required = declarations[path]
        aliases = spellings[path.lower()] - {path}
        assert aliases <= set(entry['aliases']), (path, aliases, entry['aliases'])
        names, kind, requirement = cells
        leaf = path.rsplit('.', 1)[-1]
        other = {alias.rsplit('.', 1)[-1] for alias in aliases} - {leaf}
        assert names.split(' or ') == [path, *sorted(other)], (path, names)
        assert kind == declared_type(field), (path, declared_type(field), kind)
        label = 'Required in this form' if required else 'Optional'
        if path.startswith('step.') and path.count('.') == 1:
            label = 'Depends on the action'
        if path.startswith('ai.compiled.') and path.count('.') == 2:
            label = 'Depends on the compiled action'
        assert requirement.startswith(label+'.'), (path, label, requirement)

        if path in defaults or 'default' in field:
            value = defaults.get(path, field.get('default'))
            assert f'Defaults to {value}.' in requirement, (path, value, requirement)
        elif 'default' in (field.get('description','') + requirement).lower():
            assert requirement == label+'. '+field.get('description',''), (path, requirement)
