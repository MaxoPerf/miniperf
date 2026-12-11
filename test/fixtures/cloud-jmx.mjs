import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const payload=Buffer.from([0,31,255,109,112,45,104,97,110,100,111,102,102]);
const prop=(n,v)=>'<stringProp name="'+n+'">'+v+'</stringProp>';
const tree=v=>'<hashTree>'+v+'</hashTree>';
const xml=v=>'<?xml version="1.0" encoding="UTF-8"?>\n<!-- fixture marker 📁 -->\n<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">'+tree(
  '<TestPlan guiclass="TestPlanGui" testname="Plan"><elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp></TestPlan>'+tree(v))+'</jmeterTestPlan>\n';
const thread='<ThreadGroup guiclass="ThreadGroupGui" testname="Workers">'+prop('ThreadGroup.num_threads','1')+prop('ThreadGroup.ramp_time','1')+
  '<elementProp name="ThreadGroup.main_controller" elementType="LoopController">'+prop('LoopController.loops','1')+'</elementProp></ThreadGroup>';
const inputs=(csv,upload)=>'<CSVDataSet guiclass="TestBeanGUI" testname="CSV">'+prop('filename',csv)+prop('variableNames','order')+prop('delimiter',',')+
  '<boolProp name="ignoreFirstLine">false</boolProp><boolProp name="recycle">false</boolProp><boolProp name="stopThread">true</boolProp></CSVDataSet><hashTree/>'+
  '<HTTPSamplerProxy guiclass="HttpTestSampleGui" testname="Upload" testclass="HTTPSamplerProxy">'+prop('HTTPSampler.protocol','http')+prop('HTTPSampler.domain','127.0.0.1')+
  prop('HTTPSampler.port','${__P(targetPort)}')+prop('HTTPSampler.path','/orders/${order}')+prop('HTTPSampler.method','POST')+
  '<boolProp name="HTTPSampler.DO_MULTIPART_POST">true</boolProp><elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>'+
  '<elementProp name="HTTPsampler.Files" elementType="HTTPFileArgs"><collectionProp name="HTTPFileArgs.files"><elementProp name="document" elementType="HTTPFileArg">'+
  prop('File.path',upload)+prop('File.paramname','document')+prop('File.mimetype','application/octet-stream')+'</elementProp></collectionProp></elementProp></HTTPSamplerProxy><hashTree/>';
const include=path=>'<IncludeController guiclass="IncludeControllerGui" testname="Fragment" testclass="IncludeController">'+prop('IncludeController.includepath',path)+'</IncludeController><hashTree/>';

export async function writeJmxWorkload(root,mode) {
  await mkdir(join(root,'plans/data'),{recursive:true});await mkdir(join(root,'plans/parts'),{recursive:true});await mkdir(join(root,'shared'),{recursive:true});
  await writeFile(join(root,'plans/data/rows & names.csv'),'from-uploaded-csv\n');
  await writeFile(join(root,'shared/payload.bin'),payload);
  await writeFile(join(root,'plans/data/unrelated.txt'),'unrelated');
  const workload=mode==='include' ? include('parts/fragment.jmx') : inputs('data/rows &amp; names.csv','../shared/payload.bin');
  const main=xml(thread+tree(workload));
  const fragment=xml('<TestFragmentController guiclass="TestFragmentControllerGui" testclass="TestFragmentController" testname="Fragment"/>'+tree(inputs('../data/rows &amp; names.csv','../../shared/payload.bin')));
  await writeFile(join(root,'plans/main.jmx'),main);
  await writeFile(join(root,'plans/parts/fragment.jmx'),fragment);
  return {main,fragment};
}
