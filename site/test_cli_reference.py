"""Verify CLI reference targets against the executable, including its manual parsers."""
from contextlib import chdir
import json
from pathlib import Path
import re
import subprocess
import unittest

import markdown
from check_reference import TableRows
from reference import commands, manual_flags

SITE = Path(__file__).resolve().parent


def help_text(command):
    return subprocess.check_output(
        ['node', 'dist/cli.js', *command.split(), '--help'],
        cwd=SITE.parent, text=True, timeout=30)


class CliReference(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with chdir(SITE):
            catalog = json.loads(subprocess.check_output(['node', 'options.mjs'], text=True, timeout=30))
            glossary = json.loads(Path('ref/options.json').read_text())
            pages = list(commands(catalog, glossary))
            for key in ('operator', 'utilities'):
                rows = []
                text = manual_flags(key, Path('ref', key+'.md').read_text(), rows)
                pages.append((key, '', text, dict(entries=rows)))
        cls.docs = {key: text for key, _, text, _ in pages}
        cls.rows = [(key, row) for key, _, _, meta in pages for row in meta['entries']]

    # Bug: an option in prose or in a different command could mask a missing entry.
    # Fix: match flags and their one-dash aliases to the command and its own row.
    def test_manual_options(self):
        for command in ('sdk', 'assistant', 'inspect', 'tool', 'mcp'):
            usage = help_text(command)
            expected = set(re.findall(r'--[a-z][a-z-]+', usage))
            if command == 'assistant':
                surfaces = usage.split('Author surfaces: ')[1].strip().split(', ')
                for surface in surfaces:
                    self.assertIn('`'+surface+'`', self.docs['operator'])
                expected.update(['--sample-kind', '--outcome', '--exclude-failed-transactions', '--base-digest'])
            for flag in sorted(expected):
                with self.subTest(command=command, flag=flag):
                    found = [row for key, row in self.rows if key == 'operator'
                             and row['topic'].split()[:2] == ['miniperf', command]
                             and row['title'] == flag]
                    self.assertTrue(found)
                    for row in found:
                        self.assertIn(flag[1:], row['aliases'])
                        line = next(s for s in self.docs['operator'].splitlines()
                                    if f'id="{row["anchor"]}"' in s)
                        self.assertIn(flag, line)

    def test_unique_rendered_targets(self):
        for key, text in self.docs.items():
            body = markdown.markdown(text, extensions=['tables','fenced_code','toc','attr_list'])
            for page, row in self.rows:
                if page == key:
                    self.assertEqual(body.count(f'id="{row["anchor"]}"'), 1, row['id'])

    # Bug: project help exposed a TypeScript expression and subcommands had no targets.
    # Fix: the manual contains each resolved signature and a unique command entry.
    def test_subcommands(self):
        for command in ('project', 'cloud'):
            text = self.docs['cli-'+command]
            self.assertNotIn('${', text)
            for line in help_text(command).splitlines():
                if line.startswith('miniperf '):
                    with self.subTest(line=line):
                        self.assertIn(line, text)
                        name = re.match(r'miniperf ([a-z-]+ [a-z-]+(?: try| add\b)?)', line)[1]
                        self.assert_command(name)
        for name in ('cloud','project','ai discover','ai use','ai probe','flow extract',
                     'monitor replay','monitor sources','secret set','secret list','secret rm',
                     'browser list','browser install','browser serve','watch check','watch plan',
                     'assistant author','assistant explain','assistant diagnose','assistant freeze',
                     'assistant hosted author','assistant hosted diagnose','sdk check','sdk scaffold'):
            with self.subTest(name=name):
                self.assert_command(name)

    def assert_command(self, name):
        matches = [row for _, row in self.rows if row['title'] == name]
        self.assertEqual(len(matches), 1, name)
        self.assertIn('miniperf '+name, matches[0]['aliases'])

    # Bug: the last signature for a flag replaced earlier ones and lost wrapped lines.
    # Fix: all forms and continuations must reach the same anchored option row.
    def test_journey_help(self):
        source = self.docs['cli-plan-compile-run']
        rows = TableRows(markdown.markdown(source, extensions=['tables','fenced_code'])).rows
        flag = None
        for line in help_text('compile').splitlines():
            if line.startswith('  --'):
                flag = line.split()[0][2:]
            elif not line.startswith('   '):
                # A row without an option, and its continuations, belong to the run notes.
                flag = None
                if line.startswith('  '):
                    self.assertIn(line.strip(), source)
                continue
            if flag is None:
                self.assertIn(line.strip(), source)
                continue
            with self.subTest(line=line):
                name, _, purpose = rows[flag]
                self.assertIn(' '.join(line.split()), name+' '+purpose)
        for flag in ('correlate', 'save-recordings'):
            purpose = rows[flag][2]
            self.assertIn('bare --correlate', purpose)
            self.assertIn('--save-recordings', purpose)
            self.assertIn('--correlate FILE', purpose)
            self.assertIn('--no-correlate', purpose)
            self.assertIn('incompatible', purpose)
        self.assertIn('real GET and POST', rows['correlate'][2])
        self.assertIn('by default', rows['correlate'][2])
        self.assertIn('--for PROJECT.yaml', rows['secret'][2])
        self.assertIn('miniperf.yaml', rows['secret'][2])

    def test_option_meaning(self):
        for command in ('ai probe','record','init'):
            text = self.docs['cli-'+command.replace(' ','-')]
            usage = help_text(command).splitlines()[0]
            self.assertIn(usage, text)
            if command == 'ai probe':
                line = next(s for s in text.splitlines() if 'id="check"' in s)
                for choice in re.search(r'--check ([a-z|-]+)', usage)[1].split('|'):
                    self.assertIn(choice, line)
                self.assertIn('Required', line)
        self.assertRegex(self.docs['cli-record'], r'id="output".*Required')
        self.assertRegex(self.docs['cli-record'], r'id="browser".*Defaults to `chrome`')
        self.assertRegex(self.docs['cli-init'], r'id="url".*http://localhost:3000/')


if __name__ == '__main__':
    unittest.main()
