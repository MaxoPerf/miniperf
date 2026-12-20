// The same first-parent ranges drive the npm README, GitHub Releases and static site.
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

export const legacy=JSON.parse(readFileSync(new URL('./release-history.json',import.meta.url)));
const repo='https://github.com/MaxoPerf/miniperf';
const stable=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trimEnd();

// Before the release note convention, these two merges landed after v0.1.1.
const initialNotes={
  '10fd30bbedb067029f715d0622d5091eef7d4934':'ci: Wait for npm to finish processing a release before checking the public install.',
  'fd5ae5192e51633fc0f87779cd3e446068d5038f':'docs: Try a complete YAML check for each monitoring source, including failure and recovery.',
};
function entry({subject,sha,note}){
  const pr=subject.match(/\(#(\d+)\)$/)?.[1]??subject.match(/^Merge pull request #(\d+)/)?.[1];
  const title=(note||initialNotes[sha]||subject).replace(/\s*\(#\d+\)$/,'').replace(/^TASK-\d+\s*[-—:]\s*/i,'');
  const group=/^fix|^repair|^prevent|^correct/i.test(title)?'Fixes':
    /^docs?|^guide/i.test(title)?'Documentation':/^test/i.test(title)?'Testing':
    /^feat|^add|^support/i.test(title)?'Features':/^ci|^release/i.test(title)?'Releases':'Improvements';
  const text=title.replace(/^(?:feat|fix|docs?|test|ci|release|chore|perf|refactor)(?:\([^)]*\))?!?:\s*/i,'')
    .replace(/[\x00-\x1f\x7f]/g,' ').trim();
  return {group,text:text.charAt(0).toUpperCase()+text.slice(1),...(pr?{pr:Number(pr)}:{commit:sha})};
}

export function history(commits){
  const rows=[...legacy];
  let changes=[];
  for(const commit of commits){
    changes.push(entry(commit));
    if(!commit.tag)continue;
    assert.match(commit.tag,stable);
    assert.ok(!rows.some(r=>r.version===commit.tag),'Duplicate release tag');
    rows.unshift({version:commit.tag,previous:rows[0].version,sha:commit.sha,date:commit.date,changes});
    changes=[];
  }
  return rows;
}

export function fromGit(version){
  // Developers can preview the verified baseline from a shallow checkout.
  if(git('rev-parse','--is-shallow-repository')==='true'){
    assert.ok(!version,'Publishing needs full history');
    return legacy;
  }
  const tags=new Map();
  for(const line of git('for-each-ref','--format=%(refname:short) %(objectname) %(*objectname)','refs/tags/v*').split('\n')){
    const [tag,object,peeled]=line.split(' ');
    if(!stable.test(tag.slice(1)))continue;
    const sha=peeled||object;
    assert.ok(!tags.has(sha),'Multiple release tags on the same commit');
    tags.set(sha,tag.slice(1));
  }
  const log=git('log','--reverse','--first-parent','--format=%H%x00%cs%x00%s%x00%(trailers:key=Release-Note,valueonly,separator=%x20,unfold)',legacy[0].sha+'..HEAD');
  const commits=log?log.split('\n').map(line=>{
    const [sha,date,subject,note]=line.split('\0');
    return {sha,date,subject,note,tag:tags.get(sha)};
  }):[];
  if(version){
    const head=commits.at(-1);
    assert.equal(head?.sha,process.env.GITHUB_SHA,'Expected the exact release checkout');
    assert.ok(!head.tag||head.tag===version,'Release tag mismatch');
    head.tag=version;
  }
  return history(commits);
}

// Treat titles and trailers as text, including Markdown links, HTML and mentions.
const escape=text=>text.replace(/[&<>@*_~\x60[\]\\|]/g,c=>'&#'+c.charCodeAt(0)+';');
export function markdown({version,previous,changes,date}){
  const parts=[date+' · '+(previous?'**Changes since [v'+previous+']('+repo+'/releases/tag/v'+previous+')**':'**First stable release**')];
  for(const [group,items] of Object.entries(Object.groupBy(changes,c=>c.group))){
    parts.push('### '+group+'\n\n'+items.map(c=>{
      const refs=(c.prs??(c.pr?[c.pr]:[])).map(n=>'[#'+n+']('+repo+'/pull/'+n+')');
      if(c.commit)refs.push('['+c.commit.slice(0,7)+']('+repo+'/commit/'+c.commit+')');
      return '- '+escape(c.text)+(refs.length?' '+refs.join(' · '):'');
    }).join('\n'));
  }
  const links=['[npm](https://www.npmjs.com/package/@maxoperf/miniperf/v/'+version+')','[Release history](https://miniperf.io/releases/)'];
  if(previous)links.push('[Compare changes]('+repo+'/compare/v'+previous+'...v'+version+')');
  parts.push('### Install this version\n\n```sh\nnpm install -g @maxoperf/miniperf@'+version+'\n```',links.join(' · '));
  return parts.join('\n\n');
}

export function packageReadme(readme,[current,...older]){
  const marker='<!-- release-notes -->';
  assert.equal(readme.split(marker).length,2,'Expected one release notes marker');
  const previous=older.slice(0,3).map(r=>'<details>\n<summary>v'+r.version+' · '+r.date+'</summary>\n\n'+markdown(r)+'\n\n</details>').join('\n\n');
  return readme.replace(marker,()=>['<!-- begin-changelog -->','## What’s new in v'+current.version,markdown(current),
    '### Earlier releases',previous,'<!-- end-changelog -->'].join('\n\n'));
}

export function planRelease(row,tagSha,existing,latest){
  assert.match(latest,stable);
  if(tagSha)assert.equal(tagSha,row.sha,'Release tag points at another commit');
  if(existing){
    assert.ok(tagSha&&!existing.draft&&!existing.prerelease,'Incomplete GitHub release');
    assert.equal(existing.body.replaceAll('\r\n','\n').trim(),markdown(row),'Release notes differ');
    return 'skip';
  }
  return latest===row.version?'latest':'historical';
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,version]=process.argv.slice(2);
  if(mode==='prepare'){
    const pkg=JSON.parse(readFileSync('package.json'));
    assert.equal(pkg.name,'@maxoperf/miniperf');
    writeFileSync('README.md',packageReadme(readFileSync('README.md','utf8'),fromGit(pkg.version)));
  }else if(mode==='history')console.log(JSON.stringify(fromGit()));
  else if(mode==='notes')console.log(markdown(fromGit().find(r=>r.version===version)));
  else throw Error('Expected prepare, history or notes');
}
