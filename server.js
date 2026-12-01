const { createApp } = require('./src/app');

const { server, config, close } = createApp();

server.listen(config.port, config.host, () => {
  const displayHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log(`PixGram server listening on http://${displayHost}:${config.port}`);
});

function shutdown() {
  close().then(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
