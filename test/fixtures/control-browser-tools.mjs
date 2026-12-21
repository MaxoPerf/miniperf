import {accessSync,constants} from 'node:fs';
import {delimiter,join} from 'node:path';

function available(name){
  return (process.env.PATH??'').split(delimiter).some(dir=>{
    try{accessSync(join(dir,name),constants.X_OK);return true;}
    catch{return false;}
  });
}

// The ordinary contributor job provides Chrome alone. The native job provides
// all three tools and treats any skipped test as a failure.
export function missingBrowserDriver(driver){
  if(driver==='k6-browser'&&process.env.MINIPERF_SKIP_K6_BROWSER)return 'The contributor job runs these in the native jobs';
  if(driver==='k6-browser'&&!process.env.MINIPERF_K6_PATH&&!available('k6'))return 'Requires k6';
  if(driver==='selenium'&&!available('chromedriver'))return 'Requires ChromeDriver on PATH';
  return false;
}
