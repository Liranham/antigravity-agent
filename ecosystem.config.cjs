module.exports = {
  apps: [{
    name: 'antigravity-bot',
    script: 'node_modules/.bin/tsx',
    args: 'src/index.ts',
    cwd: '/Users/hamburg/Desktop/Obsidian/Projects/antigravity-agent',
    max_restarts: 10,
    restart_delay: 5000,
    exp_backoff_restart_delay: 1000,
    max_memory_restart: '500M',
    log_date_format: 'YYYY-MM-DD HH:mm:ss',
    error_file: './logs/pm2-error.log',
    out_file: './logs/pm2-out.log',
    merge_logs: true,
  }]
};
