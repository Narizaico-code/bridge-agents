'use strict';

const VALUE_FLAGS = {
  '--drive-dir': 'driveDir',
  '--projects-root': 'projectsRoot',
  '--env-path': 'envFile',
  '--dotenv': 'envFile',
  '--base-dir': 'baseDir',
  '--slug': 'slug',
  '--project-slug': 'slug',
  '--agents': 'agents',
  '--email': 'email',
  '--smtp-user': 'email',
  '--smtp-to': 'smtpTo',
  '--smtp-pass': 'smtpPass',
  '--token': 'token',
  '--port': 'port',
};

export function parseInitArgs(argv = []) {
  const options = {
    yes: false,
    help: false,
    ngrok: false,
    remote: undefined,
    dryRun: false,
    skipInstall: false,
    noAutostart: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--yes' || arg === '-y') {
      options.yes = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--skip-install') {
      options.skipInstall = true;
    } else if (arg === '--no-autostart') {
      options.noAutostart = true;
    } else if (arg === '--remote') {
      options.remote = true;
    } else if (arg === '--no-remote') {
      options.remote = false;
    } else if (arg === '--ngrok') {
      options.ngrok = true;
    } else if (arg === '--no-mcp') {
      options.agents = 'none';
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq >= 0 ? arg.slice(0, eq) : arg;
      const key = VALUE_FLAGS[name];
      if (!key) throw new Error(`Opción desconocida: ${name}`);
      let value = eq >= 0 ? arg.slice(eq + 1) : undefined;
      if (value === undefined) {
        i += 1;
        value = argv[i];
        if (value === undefined) throw new Error(`Falta el valor para ${name}`);
      }
      options[key] = value;
    } else {
      throw new Error(`Argumento desconocido: ${arg}`);
    }
  }
  if (options.token && options.remote === undefined) options.remote = true;
  if (options.ngrok) options.remote = true;
  return options;
}
