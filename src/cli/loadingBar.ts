import pc from 'picocolors';

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export async function runWithLoadingBar<T>(label: string, task: () => Promise<T>): Promise<T> {
  if (!process.stdout.isTTY) {
    return task();
  }

  let frameIndex = 0;
  const rawWrite = process.stdout.write.bind(process.stdout) as typeof process.stdout.write;
  const rawStderrWrite = process.stderr.write.bind(process.stderr) as typeof process.stderr.write;
  let spinnerActive = true;
  let isInternalWrite = false;

  const renderSpinner = () => {
    if (!spinnerActive) return;
    isInternalWrite = true;
    rawWrite(`${pc.cyan(FRAMES[frameIndex % FRAMES.length])} ${label}`);
    isInternalWrite = false;
  };

  const clearSpinnerLine = () => {
    isInternalWrite = true;
    rawWrite('\r\u001b[2K');
    isInternalWrite = false;
  };

  const originalWrite = process.stdout.write;
  const originalStderrWrite = process.stderr.write;
  process.stdout.write = ((chunk: any, encoding?: any, callback?: any) => {
    if (spinnerActive && !isInternalWrite) {
      clearSpinnerLine();
      const written = rawWrite(chunk, encoding, callback);
      renderSpinner();
      return written;
    }
    return rawWrite(chunk, encoding, callback);
  }) as typeof process.stdout.write;

  process.stderr.write = ((chunk: any, encoding?: any, callback?: any) => {
    if (spinnerActive && !isInternalWrite) {
      clearSpinnerLine();
      const written = rawStderrWrite(chunk, encoding, callback);
      renderSpinner();
      return written;
    }
    return rawStderrWrite(chunk, encoding, callback);
  }) as typeof process.stderr.write;

  renderSpinner();

  const interval = setInterval(() => {
    if (!spinnerActive) return;
    frameIndex += 1;
    clearSpinnerLine();
    renderSpinner();
  }, 90);

  try {
    const result = await task();
    clearInterval(interval);
    spinnerActive = false;
    clearSpinnerLine();
    process.stdout.write = originalWrite;
    process.stderr.write = originalStderrWrite;
    return result;
  } catch (error) {
    clearInterval(interval);
    spinnerActive = false;
    clearSpinnerLine();
    process.stdout.write = originalWrite;
    process.stderr.write = originalStderrWrite;
    throw error;
  }
}
