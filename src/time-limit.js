// Protection against code that would block the process for too long.
// The application disconnects and restarts extensions that don't respond to it.
import vm from 'node:vm';

const context = vm.createContext({});
const script = new vm.Script('run()');

// Runs a synchronous function, returns false if it had to be interrupted.
// This is the only way to stop a regex that is backtracking.
export const runWithTimeout = (run, timeout) => {
  context.run = run;
  try {
    script.runInContext(context, { timeout });
    return true;
  } catch (e) {
    if (e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      return false;
    }

    throw e;
  } finally {
    context.run = null;
  }
};

// Resolves with the fallback value if the promise fails or takes too long
export const withDeadline = async (promise, timeout, fallback) => {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeout);
  });

  try {
    return await Promise.race([promise, deadline]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
};
