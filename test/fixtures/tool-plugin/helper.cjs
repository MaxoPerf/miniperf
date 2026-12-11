if (process.argv[2] === '--version') {
  console.log('fixture helper 1.0.0');
} else {
  console.log(JSON.stringify(process.argv.slice(2)));
  console.error('fixture diagnostic');
  process.exitCode = 7;
}
