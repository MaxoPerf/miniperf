const fake=(prefix,length)=>prefix+'DUMMY'.padEnd(length,'0');
export const credentials=[
  'access_token=DUMMY','client_secret=DUMMY','DB_PASSWORD=DUMMY','"password":"DUMMY"','secret_key=DUMMY',
  'AWS_SECRET_ACCESS_KEY=DUMMY','passphrase=DUMMY','session_id=DUMMY','private_key: DUMMY','Cookie: theme=a; sid=DUMMY',
  'sid=DUMMY','X-Api-Key: DUMMY','my password is DUMMY',
  '-----BEGIN PRIVATE KEY----- DUMMY',fake('AKIA',16),fake('ghp_',36),fake('sk-',30),
  'https://u:DUMMY@h.test/','https://h.test/?k=DUMMY','https://h.test/#DUMMY','//u:DUMMY@h.test/x',
  '/x?k=DUMMY','?k=DUMMY','/x#DUMMY','#k=DUMMY',
  'Bearer DUMMY','Basic DUMMY_ONLY','Authorization: Basic DUMMY',
];
export const ordinary=['Basic shipping','plan=Basic plan','Cookie jar','Company secretary','Token ring adapter','Secretary: Jane'];
