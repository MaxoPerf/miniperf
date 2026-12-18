// A command tool reads one JSON request on stdin and writes one JSON result on stdout.
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { arguments: args } = JSON.parse(input);
console.log(JSON.stringify({ schemaVersion: 1, result: args.cents * 1.2 }));
