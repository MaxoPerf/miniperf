"""Generate a static MiniPerf developer site from this checkout."""
from pathlib import Path
import hashlib, html, json, os, re, shutil, subprocess, sys, zipfile
import markdown
import pygments,pygments.lexers,pygments.formatters

site=Path(__file__).resolve().parent
mp=site.parent
out=Path(sys.argv[1]).resolve()
if out.is_relative_to(mp):
    raise ValueError('Choose a fresh output directory outside the package.')
out.mkdir(parents=True,exist_ok=False)
os.chdir(site)
shutil.copytree('assets',out/'assets')
shutil.copytree('signal',out/'signal')
# The selected Signal prototype and canonical homepage share one source.
lab=out/'signal/playground.html'
revision=hashlib.sha256(lab.read_bytes()+Path('assets/checkout.json').read_bytes()).hexdigest()[:12]
lab.write_text(lab.read_text().replace('../assets/checkout.json',f'../assets/checkout.json?v={revision}'))
home=Path('index.html').read_text().replace('signal/playground.html',f'signal/playground.html?v={revision}')
(out/'index.html').write_text(home)
signal=home.replace('href="library/"','href="../library/"').replace('signal/playground.html','playground.html').replace('assets/','../assets/').replace('docs.html?','../docs.html?')
(out/'signal/index.html').write_text(signal)
archive='maxoperf-miniperf-'+json.loads((mp/'package.json').read_text())['version']+'.tgz'
package=mp/'release'/archive
shutil.copy(package,out/'assets')
(out/'assets'/(archive+'.sha256')).write_text(hashlib.sha256(package.read_bytes()).hexdigest()+'  '+archive+'\n')
def tracked(folder):
    names=subprocess.check_output(['git','ls-files','-z','--',folder],cwd=mp,text=True)
    return [name for name in names.split('\0') if name]
for prefix,name in [('examples','miniperf-examples'),('agent-skill','miniperf-skill')]:
    with zipfile.ZipFile(out/'assets'/(name+'.zip'),'w',zipfile.ZIP_DEFLATED) as z:
        for f in tracked(prefix):
            if (mp/f).is_symlink(): raise ValueError(f)
            z.write(mp/f,f)
files=mp/'examples/journey'
esc=html.escape
def code(text,lang='bash'):
    text=text.strip()
    content=pygments.highlight(text,pygments.lexers.get_lexer_by_name(lang),pygments.formatters.HtmlFormatter(noclasses=True,nowrap=True,style='github-dark'))
    return f'<div class="code"><button data-copy="{esc(text,quote=True)}">Copy</button><pre><code>{content}</code></pre></div>'
def example(file):
    return code((files/file).read_text(),'yaml')
def demo(which):
    return f'<img class="demo" alt="Illustrated terminal walkthrough of {which}" src="assets/{which}.gif" width="900" height="468">'
pages={}
def add(id,section,title,desc,body):
    pages[id]=dict(section=section,title=title,desc=desc,body=body)
add('start','Getting started','Run your first journey','Combine an API lookup, a reusable flow and a browser assertion in a local test. No model key is needed for this example.','''
<h2>1. Install MiniPerf</h2><p>Use Node.js 22.12 or later and Google Chrome. The public npm build is 0.1.0. Use the <a href="#preview">preview package</a> for the newest examples, including SDK scaffolding and quoted response keys.</p>'''+code('npm install -g @maxoperf/miniperf\nminiperf --version')+'''
<h2>2. Start the library</h2><p><a href="assets/miniperf-examples.zip" download>Download the example projects ↓</a> and unpack them. Start the fixture in the folder containing <code>examples</code>. Leave this terminal open.</p>'''+code('node examples/journey/server.mjs')+'''
<h2>3. Compile, inspect and replay</h2><p>Open a second terminal in the same folder. Review <a href="library/examples-journey-catalog-mjs.html">catalog.mjs</a> before granting tool access. Inspect the new lock file before replay.</p>'''+code('miniperf plan examples/journey/miniperf.yaml\nminiperf compile examples/journey/miniperf.yaml\nminiperf run examples/journey/miniperf.yaml --frozen --trust-tools --json')+demo('replay')+'''
<p>Expect one completed iteration and zero failures. Open the reported directory for the LDJSON samples. Stop the fixture with Ctrl+C.</p><h2>Read the project</h2>'''+example('miniperf.yaml'))
add('preview','Getting started','Install the preview','The 0.1.1 development archive contains the CLI, runner and extension SDK. It has not been published to npm.','''
<p><a href="assets/maxoperf-miniperf-0.1.1.tgz" download>Download the archive ↓</a> and <a href="assets/maxoperf-miniperf-0.1.1.tgz.sha256" download>its SHA-256 checksum</a>. Run these commands from the download directory. The global command switches to this build.</p>'''+code('sha256sum -c maxoperf-miniperf-0.1.1.tgz.sha256\nnpm install -g ./maxoperf-miniperf-0.1.1.tgz\nminiperf --version')+'''<p>To switch back to the public package, run <code>npm install -g @maxoperf/miniperf@latest</code>.</p>''')
add('ai','Intent and execution','Compile intent into actions','Describe a step once, inspect the actions MiniPerf generated and replay those actions without asking a model to choose them again.',demo('compile')+'''
<h2>Start with a precise intent</h2><p>The native compiler understands explicit instructions like <code>Click CSS #reserve</code>. A live compiler can inspect the browser for a visible label. Start the <a href="#start">library fixture</a> first.</p>'''+example('live.yaml')+code('miniperf compile examples/journey/live.yaml --live --progress\nminiperf run examples/journey/live.yaml --frozen --json')+'''
<h2>Inspect the lock</h2><p>This excerpt comes from the quickstart. The source and dependency hashes detect edits. Recompile and review after a change. Deterministic actions still operate on a real application whose state can change.</p>'''+code((Path('quickstart-lock.yaml')).read_text(),'yaml')+'''
<h2>Use a local model</h2><p>Point the compiler at a compatible model endpoint. Replace MODEL with an installed model name. Review the data that may be sent before running.</p>'''+code('miniperf compile examples/journey/live.yaml --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL')+'''
<p><a href="library/docs-inference-providers.html">Choose a provider or installed agent →</a></p>''')
add('runtime','Intent and execution','Choose when AI runs','Compile once for a fixed action sequence. Use runtime evaluation for a decision that depends on the current page.','''
<h2>Check a live page</h2><p>Here the click and text check are deterministic. Only the final instruction asks for a visual judgment. Run the fixture first. The Cursor example requires a configured local provider and may send screenshots to its model.</p>'''+example('free-runtime.yaml')+code('miniperf run examples/journey/free-runtime.yaml --runtime-provider cursor --json')+'''
<h2>Recompile at launch</h2><p>This source requests three actions in sequence, including two separate text assertions. A launch-time compile can choose new targets. Check <a href="library/docs-journeys.html#compile-an-instruction-on-every-run">provider configuration and permissions</a> before using it.</p>'''+example('compile-on-run.yaml')+'''
<h2>Mix fixed and live decisions</h2><p>The two layouts swap positions. A model picks the red cover at runtime and a frozen step reserves the book. <a href="library/docs-journeys.html#compile-through-runtime-ai-steps">Follow the full example →</a></p>'''+example('mixed.yaml'))
add('selectors','Intent and execution','Repeat checks and try fallback selectors','Put checks in an ordered list. Within each check, list alternate locators in priority order.','''
<p>With the library fixture running, this project checks two different elements. If the ID no longer identifies the status, the first check can use the CSS selector. The second check runs independently.</p>'''+code('''version: 1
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
add('sdk','Build and extend','Write a TypeScript extension','Use the bundled SDK to extend MiniPerf. Generate a measured transaction, build it and check the plugin contract.',demo('sdk')+'''
<h2>Scaffold and check</h2><p>Install the <a href="#preview">0.1.1 preview</a> first. From the directory containing the downloaded archive, run the following. The local dependency supplies the import <code>@maxoperf/miniperf/sdk</code>.</p>'''+code('miniperf sdk scaffold measured-plugin --typescript\ncd measured-plugin\nnpm install --save-dev ../maxoperf-miniperf-0.1.1.tgz\nnpm run build\nminiperf sdk check dist/index.js')+'''
<p>The checker loads plugin code. Run it only on trusted projects. Look for a successful conformance result before wiring a plugin into a test.</p><h2>Call a plugin from YAML</h2>'''+example('sdk-hooks.yaml')+'''
<p><a href="library/packages-sdk-README.html">SDK contract, hooks and MCP examples →</a></p>''')
add('cloud','Build and extend','Move a project to MaxoPerf','Use MiniPerf for local execution and project exchange. Use the MaxoPerf CLI to manage platform resources as code.','''
<h2>Preview an upload</h2><p>These preview commands require a matching MaxoPerf API and project editor access. Set the HTTPS origin, account, project and token in your shell. Keep credentials out of YAML. Check the destination and file list before uploading.</p>'''+code((mp/'docs/journeys.md').read_text().split('Preview the transfer in Bash.')[1].split('```bash\n')[1].split('```')[0])+'''
<h2>Approve a new remote copy</h2><p>Replace REVISION with the exact local hash you reviewed. This stores a source copy. Launching managed workers is a separate operation with its own review. A cloud runner needs a reachable target or a configured tunnel to access a private site.</p>'''+code('miniperf cloud push examples/journey/miniperf.yaml "${target[@]}" --apply --revision REVISION --base new')+'''
<p><a href="library/docs-journeys.html#exchange-projects-with-maxoperf">Register, launch and inspect results →</a></p><p><a href="library/docs-journeys.html#exchange-projects-with-maxoperf">MaxoPerf CLI and migration guide →</a></p>''')
add('performance','Intent and execution','Run an API load test','Try a minute of traffic against the local library. Give each virtual reader a distinct request header.', '<p>Start the <a href="#start">example server</a> first. Set the initial concurrency to two, the concurrency limit to four and the target arrival rate to eight per second.</p>'+example('resize.yaml')+code('miniperf plan examples/journey/resize.yaml\nminiperf run examples/journey/resize.yaml --json')+'<p>Compare the completed iterations with the target. Look for errors and latency changes before increasing concurrency. Only run load against systems you own or have permission to test.</p>')
samples={'AI and replay':'checkout forest forest-agent miniperf compile-on-run live live-loop free-runtime providers guidance debug-ai reviewed-form', 'Browser and API':'browsers elements resize inventory mixed page-script reserve lookup named', 'Data and shared state':'cities datasets outputs quoted-fields shared-workers state counter stock', 'Extensions and deployment':'sdk-hooks loop-hooks tunnel managed-reservation'}
body='<p><a download href="assets/miniperf-examples.zip">Download projects and supporting files ↓</a> · <a href="library/examples.html">All source files</a></p><p>Use the <a href="#preview">preview build</a> and keep each YAML file beside its supporting files. Start with the <a href="#start">local fixture</a>. Review tools, network destinations and <a href="#runtime">model settings</a> before running. Some examples require credentials or cloud access.</p><input id="filter" type="search" placeholder="Filter by filename or YAML key" aria-label="Filter examples">'
for group,names in samples.items():
 body+='<section><h2>'+group+'</h2>'
 for n in names.split():
  f=n+'.yaml'
  body+='<details><summary>'+f+'</summary>'+example(f)+code('miniperf plan examples/journey/'+f)+'</details>'
 body+='</section>'
add('examples','Reference','Explore 33 YAML examples','Open a project to read its source and copy the command to inspect its plan.',body)
add('internals','Reference','Inside MiniPerf','Trace a journey from its source to the worker that reports the results.', '<h2>Follow a run</h2><p><a href="library/docs-journey-internals.html">Runner internals</a> · <a href="library/docs-journeys.html">Journey reference</a></p><h2>Connect tools</h2><p><a href="library/docs-assistants.html">Agent setup</a> · <a href="library/agent-skill-references-tools.html">MCP operations</a> · <a href="library/docs-inference-providers.html">Inference providers</a></p><h2>Browse the complete collection</h2><p><a href="library/">Developer library →</a></p>')

def guide(source):
 parts=source.split('\n',1)[1].split('```')
 return ''.join(code(x.split('\n',1)[1]) if i%2 else markdown.markdown(x,extensions=['tables']) for i,x in enumerate(parts))
guideText=(mp/'docs/local-agents.md').read_text()
(out/'local-agents.md').write_text(guideText.replace('../examples/journey/forest-agent.yaml','assets/forest-agent.yaml').replace('../examples/journey/forest.yaml','assets/forest.yaml').replace('journeys.md#','library/docs-journeys.html#').replace('assistants.md#','library/docs-assistants.html#'))
for f in ['forest.yaml','forest-agent.yaml','forest.svg']:shutil.copy(files/f,out/'assets'/f)
add('local-agent','Build and extend','Compile and evaluate with your agent','Connect Codex, Claude Code, Cursor or agy to MiniPerf. Try the same agent in both phases or pair a compiler with a visual evaluator.', '<p><a download href="assets/miniperf-examples.zip">Download the examples and server ↓</a> · <a href="local-agents.md">Markdown guide</a></p>'+guide((out/'local-agents.md').read_text()).replace('href="assets/forest.yaml"','href="#forest"').replace('href="assets/forest-agent.yaml"','href="#forest-agent"')+'<h2 id="forest-agent">Full combined test</h2>'+example('forest-agent.yaml'))
pages['local-agent']['body']=pages['local-agent']['body'].replace('href="#forest-agent"','href="assets/forest-agent.yaml"')
pages['agents']['body']='<p><a href="#local-agent">Use your agent as the MiniPerf compiler and runtime evaluator →</a></p>'+pages['agents']['body']
add('forest','Intent and execution','Check a book cover with AI','Run the Visual AI example in Chrome. A live visual assertion checks the artwork even when the book title stays the same.', '''<div class="forest"><img src="assets/forest.svg" width="160" height="213" alt="Pacific Trails with evergreen trees, a sun and a winding river"><p>“Ensure page shows a picture of a book with a forest cover”</p></div>
<h2>Start the fixture</h2><p><a href="assets/miniperf-examples.zip" download>Download the examples ↓</a> and unpack them. Install Chrome, MiniPerf and an image-capable agent CLI. <a href="#local-agent">Connect and probe your agent</a> before sharing a screenshot. In one terminal run</p>'''+code('node examples/journey/server.mjs')+'''<h2>Read the test</h2><p>Open <code>examples/journey/forest.yaml</code>. Navigation is fixed. The second step asks the evaluator for a new decision on every run.</p>'''+example('forest.yaml')+'''<h2>Evaluate in Chrome</h2><p>In a second terminal, use the same directory. With Cursor signed in, run</p>'''+code('miniperf run examples/journey/forest.yaml --runtime-provider cursor --json')+'''<p>To try a negative case, replace the illustration in the unpacked <code>examples/journey/forest.svg</code> with a plain book cover and rerun. Inspect the visual verdict. Restore the original artwork and stop the server with Ctrl+C.</p><p><a href="#local-agent">Add a compiled reservation and replay it with a live evaluator →</a></p>''')
for key in ['ai','runtime']:pages[key]['body']='<p><a href="#local-agent">Use your installed agent for this step →</a> · <a href="#forest">Try the forest cover example</a></p>'+pages[key]['body']

checkout=json.loads(Path('assets/checkout.json').read_text())
with zipfile.ZipFile(out/'assets/maxomart-checkout.zip','w',zipfile.ZIP_DEFLATED) as z:
    z.write(files/'checkout.yaml','checkout.yaml')
    z.write(files/'maxomart.md','maxomart.md')
    z.write('assets/checkout.lock.yaml','checkout.lock.yaml')
    z.writestr('compiled.yaml',checkout['compiled'])
shutil.copy(files/'checkout.yaml',out/'assets')
shutil.copy(files/'maxomart.md',out/'assets')
add('checkout','Intent and execution','From “Perform checkout” to 21 actions','Walk through one guest order on demo.maxoperf.com. The recorded Lab sends no traffic. Running this project submits one synthetic order.', '''
<p><a href="index.html#lab">Open the Lab ↗</a> · <a href="assets/maxomart-checkout.zip" download>Download the source, lock and expanded YAML ↓</a></p>
<h2>Start with the intent</h2><p>Four of the six steps use AI. The <code>instruction</code> says what to do. Optional <code>directives</code> guide the agent. The guest scenario shares the <a href="assets/maxomart.md">store guide</a> across all four steps. Checkout adds two short rules. With <code>data: synthetic</code>, the compiler chooses fictional form values. You supply no name, address or card details.</p>'''+example('checkout.yaml')+'''
<h2>Do I need mode or action?</h2><p>For checkout, omit both. MiniPerf inherits <code>mode</code> and defaults to <code>auto</code>. The compiler chooses the actions. Write <code>- ai: Verify the photo shows a person facing a mountain lake.</code> The compiler can defer this judgment to a vision model. The Compiled tab shows its decision as <code>mode: runtime</code>. In runtime mode, <code>action</code> defaults to <code>assert</code>. Choose <code>act</code>, <code>type</code> or <code>read</code> explicitly for other operations. A handwritten <code>compiled</code> list already specifies what to do, so you can omit <code>action</code>. Run <code>miniperf plan checkout.yaml --explain</code> after compilation to see which checks need a runtime provider.</p>
<h2>Read the generated sequence</h2><p>Choose <strong>Compile intent</strong> in the Lab. The coding agent mapped “Perform checkout” to 21 actions. MiniPerf validated and saved the actions in the lock. Check the generated data before running. The explicit subtotal assertion enforces the price. The photo check still uses a vision agent at runtime.</p>'''+code(checkout['compiled'],'yaml')+'''
<h2>Replay the reviewed version</h2><p>Install the <a href="#preview">preview CLI</a> and Chrome. <a href="#local-agent">Connect an image-capable agent</a>. Unzip the download, inspect the lock, then run from the extracted directory. The photo check sends a masked screenshot to your chosen evaluator and may incur provider charges. Use only synthetic data.</p>'''+code('miniperf plan checkout.yaml\nminiperf run checkout.yaml --frozen --runtime-provider codex --json')+'''
<p>The 21 actions replay in order. The photo judgment runs fresh each time. If the photo fails, the checkout stops. After submission the test checks the confirmation heading and saves the order ID. Check the store before retrying a failed confirmation.</p>
<h2>Compile your own version</h2><p>Copy <code>checkout.yaml</code> and <code>maxomart.md</code> into a fresh folder so the compiler cannot reuse the lock. A new model response may differ. Review the selectors, values and single submit action before replay.</p>'''+code(checkout['commands']))

pages={k:pages[k] for k in ['start','preview','ai','runtime','checkout','forest','selectors','performance','local-agent','agents','sdk','cloud','examples','internals']}
library=out/'library'
library.mkdir()
revision=subprocess.check_output(['git','rev-parse','HEAD'],cwd=mp,text=True).strip()
sources=sorted(tracked('docs')+tracked('examples')+tracked('agent-skill')+['packages/sdk/README.md'])
links={name:re.sub('[^a-zA-Z0-9_-]','-',name.removesuffix('.md'))+'.html' for name in sources}
def reference(path, title, body):
    path.write_text(f'''<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{esc(title)} · MiniPerf</title>
<style>
body{{margin:0 auto;width:min(90%,880px);font:17px/1.65 system-ui;color:#e4e6df;background:#0d100e;overflow-wrap:anywhere;padding-bottom:80px}}
a{{color:#d4fc46;text-underline-offset:4px}}header{{padding:22px 0;border-bottom:1px solid #454841;margin-bottom:32px;display:flex;gap:24px}}
h1,h2,h3{{letter-spacing:-.03em;line-height:1.15;margin:1.5em 0 .6em}}pre,table{{display:block;overflow:auto;background:#181e18;padding:1em;border-radius:12px;font-size:14px}}code{{color:#daeac4}}td,th{{text-align:left;padding:.6em;border-bottom:1px solid #454841}}img{{max-width:100%}}
</style><header><a href="../">MiniPerf.io</a><a href="../docs.html">Guides</a><a href="./">Reference</a></header>
<main>{body}</main></html>''')
groups={
    'AI and browser journeys':'journeys runtime-assertion local-agents inference-providers',
    'CLI and MaxoPerf':'distribution terminal cli-boundaries maxoperf live-control',
    'SDK and agents':'README SKILL assistants tools',
    'Engine and schemas':'journey-internals schemas functional-capabilities executors native-tools remote',
    'Load tests and converters':'converters url-shorthand jmeter-csv jmeter-grpc gatling-generated dotnet-load testng-source apiritif-expressions',
    'Results and monitoring':'results replay-jmeter-evidence phantom-phout vegeta monitoring-graphite monitoring-server-agent',
    'Services':'services services-pip-install services-proxy-recorder services-unpacker',
}
catalog=[]
def category(name):
    if name.startswith('examples/'):
        return 'Example projects and flows' if name.endswith(('.yaml','.yml')) else 'Example code and fixtures'
    return next((label for label,keys in groups.items() if Path(name).stem in keys.split()),'More references')
for name,file in links.items():
    text=(mp/name).read_text()
    if name.endswith('.md'):
        def rewrite(match):
            dest=match[1]
            if re.match('^(?:[a-z]+:|#|/)',dest):return match[0]
            raw,sep,fragment=dest.partition('#')
            key=os.path.normpath(os.path.join(os.path.dirname(name),raw))
            target=links.get(key,'https://github.com/MaxoPerf/miniperf/blob/'+revision+'/'+key)
            return 'href="'+esc(target+sep+fragment)+'"'
        body=markdown.markdown(text,extensions=['tables','fenced_code','toc'])
        body=re.sub('href="([^"]+)"',rewrite,body)
    else:
        body='<h1>'+esc(name)+'</h1><pre>'+esc(text)+'</pre>'
    heading=re.search(r'^# (.+)$',text,re.M) if name.endswith('.md') else None
    title=heading[1].strip() if heading else name.removeprefix('examples/')
    if name=='docs/functional-capabilities.json':title='Functional executor capabilities'
    if name=='packages/sdk/README.md':title='MiniPerf extension SDK'
    catalog.append(dict(title=title,source=name,group=category(name),href='library/'+file))
    reference(library/file,title,body)

def collection(examples):
    title='Example sources' if examples else 'Developer library'
    entries=[row for row in catalog if not examples or row['source'].startswith('examples/')]
    intro='Download the complete projects to keep fixtures beside each test.' if examples else 'Find a guide, inspect the engine or open an example. Start with the quickstart for your first run.'
    body=f'''<h1>{title}</h1><p>{intro}</p>
    <p><a href="../docs.html#start">Quickstart</a> · <a href="../assets/miniperf-examples.zip" download>Download examples</a> · <a href="../llms.txt">Agent index</a></p>
    <input type="search" aria-label="Search library" placeholder="Search by topic, title or filename" hidden>
    <p role="status">{len(entries)} entries</p>'''
    for label in [*groups,'More references','Example projects and flows','Example code and fixtures']:
        rows=[row for row in entries if row['group']==label]
        if not rows:continue
        body+='<section><h2>'+esc(label)+'</h2>'
        for row in sorted(rows,key=lambda r:r['title'].casefold()):
            name=row['source']
            body+=f'''<a data-source="{esc(name)}" href="{links[name]}">{esc(row['title'])}<small>{esc(name)}</small></a>'''
        body+='</section>'
    body+=Path('library.template').read_text()
    reference(library/('examples.html' if examples else 'index.html'),title,body)
collection(False)
collection(True)
out.joinpath('docs.html').write_text(Path('docs.template').read_text().replace('___CATALOG___',json.dumps(catalog).replace('<','\\u003c')).replace('___PAGES___',json.dumps(pages).replace('</','<\\/')))
out.joinpath('llms.txt').write_text('# MiniPerf\n\n> Local performance and functional tests. Compile intent, inspect actions, replay the frozen plan. Live AI evaluation can vary.\n\nInstall with npm install -g @maxoperf/miniperf. Check miniperf --version and miniperf --help before using preview commands. Review external tools, costs, targets and data access with the user before execution. Never include secret values in YAML.\n\n'+''.join('- ['+v['title']+'](docs.html#'+k+'): '+v['desc']+'\n' for k,v in pages.items())+'\n## Static references\n\n- [MCP tools](library/agent-skill-references-tools.html)\n- [Local assistants](library/docs-assistants.html)\n- [Journey syntax](library/docs-journeys.html)\n- [Source projects](library/examples.html)\n- [Runner internals](library/docs-journey-internals.html)\n')

with (out/'llms.txt').open('a') as f:f.write('\n- [Use installed agents for compilation and runtime](local-agents.md)\n- [Checkout source](assets/checkout.yaml) · [Store context](assets/maxomart.md) · [Reviewed lock](assets/checkout.lock.yaml)\n- [Forest test](assets/forest.yaml)\n- [Compiled reservation and live cover check](assets/forest-agent.yaml)\n')

# Keep long-form references readable without client-side JavaScript.

with (out/'llms.txt').open('a') as index:
    index.write('\n## Complete library\n')
    for row in catalog:
        index.write(f"- [{row['title']}]({row['href']}) ({row['group']})\n")
