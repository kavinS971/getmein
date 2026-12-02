// PM2 process config: pm2 start ecosystem.config.js
module.exports = {
  apps: [{
    name: 'getmein',
    script: 'server.js',
    env: { NODE_ENV: 'production' },
    max_memory_restart: '300M',
  }],
};
