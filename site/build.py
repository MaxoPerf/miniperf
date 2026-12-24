"""Generate a static MiniPerf developer site from this checkout."""
from pathlib import Path
import hashlib, html, json, os, re, shutil, subprocess, sys, zipfile
import markdown

site=Path(__file__).resolve().parent
mp=site.parent
out=Path(sys.argv[1]).resolve()
if out.is_relative_to(mp):
    raise ValueError('Choose a fresh output directory outside the package.')
out.mkdir(parents=True,exist_ok=False)
os.chdir(site)
shutil.copytree('assets',out/'assets')
shutil.copytree('signal',out/'signal')
# Editors load the journey schema from this address: `init` and `run URL` write it into each file.
(out/'schemas').mkdir()
shutil.copy(mp/'schemas/journey-v1.schema.json',out/'schemas/journey-v1.json')
# The selected Signal prototype and canonical homepage share one source.
lab=out/'signal/playground.html'
revision=hashlib.sha256(lab.read_bytes()+b''.join(f.read_bytes() for f in [Path('assets/checkout.json'),*sorted(Path('assets/flows').glob('*.json'))])).hexdigest()[:12]
lab.write_text(lab.read_text().replace("'../assets/'+sample.file",f"'../assets/'+sample.file+'?v={revision}'"))
from releases import render_releases
latest=render_releases(out,mp)
home=Path('index.html').read_text()
version=json.loads((mp/'package.json').read_text())['version']
home=home.replace('{{miniperf-version}}',version)
home=home.replace('<span data-build></span>',f'<a data-build href="releases/">Releases · v{html.escape(latest)}</a>')
home=re.sub(r'docs.html\?theme=signal#([a-z-]+)',lambda m:'library/examples.html' if m[1]=='examples' else 'library/guide-'+{'local-agent':'local-agents','agents':'mcp','start':'start'}.get(m[1],m[1])+'.html',home)
home=home.replace('href="library/guide-start.html">Docs','href="docs.html">Docs').replace('href="library/guide-start.html">Get started','href="docs.html">Get started')
home=home.replace('signal/playground.html',f'signal/playground.html?v={revision}')
(out/'index.html').write_text(home)
signal=home.replace('href="releases/','href="../releases/').replace('href="./"','href="../"').replace('href="library/','href="../library/').replace('href="docs.html','href="../docs.html').replace('signal/playground.html','playground.html').replace('="assets/','="../assets/')
# The Signal prototype is a second view of / and keeps its canonical.
(out/'signal/index.html').write_text(signal)
(out/'robots.txt').write_text('User-agent: *\nAllow: /\nSitemap: https://miniperf.io/sitemap.xml\n')
def tracked(folder):
    names=subprocess.check_output(['git','ls-files','-z','--',folder],cwd=mp,text=True)
    return [name for name in names.split('\0') if name and name!='examples/.npmignore']
for prefix,name in [('examples','miniperf-examples'),('agent-skill','miniperf-skill')]:
    with zipfile.ZipFile(out/'assets'/(name+'.zip'),'w',zipfile.ZIP_DEFLATED) as z:
        for f in tracked(prefix):
            if (mp/f).is_symlink(): raise ValueError(f)
            z.write(mp/f,f)
files=mp/'examples/api/journey'
if not files.is_dir():files=mp/'examples/journey'
esc=html.escape
def code(text,lang='bash'):
    text=text.strip()
    return f'<div class="code"><button data-copy="">Copy</button><pre><code class="language-{lang}">{esc(text)}</code></pre></div>'
from recordings import hero_text
def example(file):
    return code((files/file).read_text(),'yaml')
pages={}
def add(id,section,title,desc,body):
    if files.parent.name=='api':
        body=body.replace('examples/journey/',files.relative_to(mp).as_posix()+'/')
    pages[id]=dict(section=section,title=title,desc=desc,body=body)
add('start','Getting started','Tutorial: your first browser journey','Combine an API lookup, a reusable flow and a browser assertion in a local test. The journey in steps 1 to 3 needs no model key.','''<!--hero-->
<h2>1. Install MiniPerf</h2><p>Use Node.js 22.12 or later and Google Chrome. Run <code>npx @maxoperf/miniperf --help</code> for a one-off command or install the CLI globally.</p>'''+code('npm install -g @maxoperf/miniperf\nminiperf --version')+'''
<h2>2. Start the library</h2><p><a href="assets/miniperf-examples.zip" download>Download the example projects ↓</a> and unpack them. Start the fixture in the folder containing <code>examples</code>. Leave this terminal open.</p>'''+code('node examples/journey/server.mjs')+'''
<h2>Read the project</h2>'''+example('miniperf.yaml')+'''
<h2>3. Compile, inspect and replay</h2><p>Open a second terminal in the same folder. Review <a href="library/examples-journey-catalog-mjs.html">catalog.mjs</a> before granting tool access. Inspect the new lock file before replay.</p>'''+code('miniperf plan examples/journey/miniperf.yaml\nminiperf compile examples/journey/miniperf.yaml\nminiperf run examples/journey/miniperf.yaml --frozen --trust-tools --json')+'''
<p>Expect one completed iteration and zero failures. Open the reported directory for the LDJSON samples. Stop the fixture with Ctrl+C.</p>
<h2>Run what the recording shows</h2>'''+hero_text())
add('install','Getting started','Install MiniPerf','Run a single command with npx or install the CLI once with npm. Use Node.js 22.12 or later.','''
<h2>Try one command</h2>'''+code('npx @maxoperf/miniperf --version')+'''
<h2>Install globally</h2>'''+code('npm install -g @maxoperf/miniperf\nminiperf --help')+'''
<h2>Use a project lockfile</h2>'''+code('npm install --save-dev --save-exact @maxoperf/miniperf\nnpx miniperf --version')+'''
<p>Check <code>miniperf --version</code> against the features you need. The bundled SDK and both long flag spellings require 0.1.1 or later. Continue to <a href="#installation">automatic tool installation</a>.</p>''')
add('ai','Intent and execution','Compile intent into actions','Describe a step once, inspect the actions MiniPerf generated and replay those actions without asking a model to choose them again.','''
<h2>Start with a precise intent</h2><p>Every plain sentence needs an AI provider at compile time, even <code>Click CSS #reserve</code>. Set one up once with <code>miniperf ai use</code>. With <code>--live</code>, compile can also inspect the browser for a visible label. Start the <a href="#start">library fixture</a> first.</p>'''+example('live.yaml')+code('miniperf compile examples/journey/live.yaml --live --progress\nminiperf run examples/journey/live.yaml --frozen --json')+'''
<h2>Inspect the lock</h2><p>This excerpt comes from the quickstart. The source and dependency hashes detect edits. Recompile and review after a change. Deterministic actions still operate on a real application whose state can change.</p>'''+code((Path('quickstart-lock.yaml')).read_text(),'yaml')+'''
<h2>Use a local model</h2><p>Point the compiler at a compatible model endpoint. Replace MODEL with an installed model name. Review the data that may be sent before running.</p>'''+code('miniperf ai use local --endpoint http://127.0.0.1:8080/v1 --model MODEL\nminiperf compile examples/journey/live.yaml --live')+'''
<p><a href="library/docs-inference-providers.html">Choose a provider or installed agent →</a></p>''')
add('runtime','Intent and execution','When AI runs: compile, freeze or runtime','Compile once for a fixed action sequence. Use runtime evaluation for a decision that depends on the current page.','''
<h2>Check a live page</h2><p>Here the click and text check are deterministic. Only the final instruction asks for a visual judgment. Run the fixture first. The Cursor example requires a configured local provider and may send screenshots to its model.</p>'''+example('free-runtime.yaml')+code('miniperf run examples/journey/free-runtime.yaml --json')+'''
<h2>Recompile at launch</h2><p>This source requests three actions in sequence, including two separate text assertions. A launch-time compile can choose new targets. Check <a href="library/docs-journeys.html#compile-an-instruction-on-every-run">provider configuration and permissions</a> before using it.</p>'''+example('compile-on-run.yaml')+'''
<h2>Mix fixed and live decisions</h2><p>The two layouts swap positions. A model picks the red cover at runtime and a frozen step reserves the book. <a href="library/docs-journeys.html#compile-through-runtime-ai-steps">Follow the full example →</a></p>'''+example('mixed.yaml'))
add('selectors','Intent and execution','Add fallback selectors','Put checks in an ordered list. Within each check, list alternate locators in priority order.','''
<p>With the library fixture running, this project checks two different elements. If the ID no longer identifies the status, the first check can use the CSS selector. The second check runs independently.</p>'''+code('''# Try locators in order within one check. Repeat assertText for another check.
version: 1
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: "output"}]
          expected: Reserved
      - assertText:
          locators: [{by: id, value: reserve}, {by: css, value: "button"}]
          expected: Reserve book''','yaml')+'''<p>Save as <code>checks.yaml</code> and run <code>miniperf run checks.yaml --json</code>. Avoid duplicate mapping keys. Keep each action in its own list item.</p>''')
add('agents','Build and extend','Connect a coding agent','Give your agent a local MiniPerf workspace for validation, compilation and debugging. Keep execution and cloud permissions explicit.','''
<p><a href="assets/miniperf-skill.zip" download>Download the agent skill ↓</a> · <a href="library/agent-skill-references-tools.html">Browse the tool reference</a> · <a href="llms.txt">Read the plain-text index</a></p>
<h2>Configure a stdio MCP server</h2><p>Replace the workspace path below. The client starts the installed CLI. Begin with a small project and minimal grants.</p>'''+code(json.dumps({'mcpServers':{'miniperf':{'command':'miniperf','args':['mcp','--workspace','/absolute/path/to/project']}}},indent=2),'json')+'''
<h2>Give your agent a bounded task</h2>'''+code('Validate miniperf.yaml with project_validate. Explain the planned browser and API steps. Show the proposed changes before editing. Do not start a run or upload anything.','text')+'''
<p>Inspect compiler output and permissions before running. Never put tokens in a project file. <a href="library/docs-assistants.html">Agent setup and troubleshooting →</a></p>''')
add('sdk','Build and extend','Write a TypeScript extension','Use the bundled SDK to extend MiniPerf. Generate a measured transaction, build it and check the plugin contract.','''
<h2>Scaffold and check</h2><p>Install <a href="#install">MiniPerf</a> version 0.1.1 or later first. The local dependency supplies the import <code>@maxoperf/miniperf/sdk</code>.</p>'''+code('miniperf sdk scaffold measured-plugin --typescript\ncd measured-plugin\nnpm install --save-dev @maxoperf/miniperf\nnpm run build\nminiperf sdk check dist/index.js')+'''
<p>The checker loads plugin code. Run it only on trusted projects. Look for a successful conformance result before wiring a plugin into a test.</p><h2>Call a plugin from YAML</h2>'''+example('sdk-hooks.yaml')+'''
<p><a href="library/packages-sdk-README.html">SDK contract, hooks and MCP examples →</a></p>''')
def cloud_preview():
    for path in [mp/'docs/journeys.md',*sorted(Path('guides').glob('*.md'))]:
        for block in re.findall(r'^```bash\n(.*?)^```',path.read_text(),re.M|re.S):
            if 'target=(--origin ' in block and 'miniperf cloud diff ' in block:return block
    raise ValueError('Missing cloud preview block defining target=(--origin ...)')
add('cloud','Build and extend','Move a project to MaxoPerf','Use MiniPerf for local execution and project exchange. Use the MaxoPerf CLI to manage platform resources as code.','''
<h2>Review an upload</h2><p>These commands require a matching MaxoPerf API and project editor access. Set the HTTPS origin, account, project and token in your shell. Keep credentials out of YAML. Check the destination and file list before uploading.</p>'''+code(cloud_preview())+'''
<h2>Approve a new remote copy</h2><p>Replace REVISION with the exact local hash you reviewed. This stores a source copy. Launching managed workers is a separate operation with its own review. A cloud runner needs a reachable target or a configured tunnel to access a private site.</p>'''+example('miniperf.yaml')+code('miniperf cloud push examples/journey/miniperf.yaml "${target[@]}" --apply --revision REVISION --base new')+'''
<p><a href="library/docs-journeys.html#exchange-projects-with-maxoperf">Register, launch and inspect results →</a></p><p><a href="library/docs-journeys.html#exchange-projects-with-maxoperf">MaxoPerf CLI and migration guide →</a></p>''')
add('performance','Intent and execution','Run an API load test','Try a minute of traffic against the local library. Give each virtual reader a distinct request header.', '<p>Start the <a href="#start">example server</a> first. Set the initial concurrency to two, the concurrency limit to four and the target arrival rate to eight per second.</p>'+example('resize.yaml')+code('miniperf plan examples/journey/resize.yaml\nminiperf run examples/journey/resize.yaml --json')+'<p>Compare the completed iterations with the target. Look for errors and latency changes before increasing concurrency. Only run load against systems you own or have permission to test.</p>')
add('forest','Intent and execution','Tutorial: check an image with AI','Run the Visual AI example in Chrome. A live visual assertion checks the artwork even when the book title stays the same.', '''<div class="forest"><img src="assets/forest.svg" width="160" height="213" alt="Pacific Trails with evergreen trees, a sun and a winding river"><p>“Ensure page shows a picture of a book with a forest cover”</p></div>
<h2>Start the fixture</h2><p><a href="assets/miniperf-examples.zip" download>Download the examples ↓</a> and unpack them. Install Chrome, MiniPerf and an image-capable agent CLI. <a href="#local-agents">Connect and probe your agent</a> before sharing a screenshot. In one terminal run</p>'''+code('node examples/journey/server.mjs')+'''<h2>Read the test</h2><p>Open <code>examples/journey/forest.yaml</code>. Navigation is fixed. The second step asks the evaluator for a new decision on every run.</p>'''+example('forest.yaml')+'''<h2>Evaluate in Chrome</h2><p>In a second terminal, use the same directory. With Cursor signed in, run</p>'''+code('miniperf run examples/journey/forest.yaml --json')+'''<p>To try a negative case, replace the illustration in the unpacked <code>examples/journey/forest.svg</code> with a plain book cover and rerun. Inspect the visual verdict. Restore the original artwork and stop the server with Ctrl+C.</p><p><a href="#local-agents">Add a compiled reservation and replay it with a live evaluator →</a></p>''')
for f in ['forest.yaml','forest-agent.yaml','forest.svg']:shutil.copy(files/f,out/'assets'/f)
checkout=json.loads(Path('assets/checkout.json').read_text())
with zipfile.ZipFile(out/'assets/maxomart-checkout.zip','w',zipfile.ZIP_DEFLATED) as z:
    z.write(files/'checkout.yaml','checkout.yaml')
    z.write(files/'maxomart.md','maxomart.md')
    z.write('assets/checkout.lock.yaml','checkout.lock.yaml')
    z.writestr('compiled.yaml','# Review the ordered checkout actions and live visual check before execution.\n'+checkout['compiled'])
shutil.copy(files/'checkout.yaml',out/'assets')
shutil.copy(files/'maxomart.md',out/'assets')

from catalog import render
revision=subprocess.check_output(['git','rev-parse','HEAD'],cwd=mp,text=True).strip()
render(out,mp,tracked,pages,revision,latest)
