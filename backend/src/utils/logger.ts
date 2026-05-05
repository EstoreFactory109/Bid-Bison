import chalk from 'chalk';
export const logger = {
  info: (message: string) => {
    console.log(chalk.green(`[INFO] ${message}`));
  },
  error: (message: string) => {
    console.error(chalk.red(`[ERROR] ${message}`));
  },
};
