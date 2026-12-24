import {accessSync,constants} from 'node:fs';
import {delimiter,join} from 'node:path';

function available(name){
  return (process.env.PATH??'').split(delimiter).some(dir=>{
    try{accessSync(join(dir,name),constants.X_OK);return true;}
    catch{return false;}
  });
}

export function missingBrowserDriver(driver){
  if(driver==='k6-browser'&&!process.env.MINIPERF_K6_PATH&&!available('k6'))return 'Requires k6';
  if(driver==='selenium'&&!available('chromedriver'))return 'Requires ChromeDriver on PATH';
  return false;
}
