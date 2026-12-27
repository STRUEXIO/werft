import { setTimeout as sleep } from 'node:timers/promises';
import { connect } from './werft-runner-device.mjs';

const work = await connect('Werft Mock', process.argv[3]);
while (work) {
  const job = await work('claim');
  if (job.runId) {
    const { runId, attempt, title, answer } = job;
    if (answer) {
      const text = '# ' + title + '\n\nTest draft for ' + answer + (job.instruction ? '\n\n' + job.instruction : '');
      await work('result', { runId, attempt, text: text.slice(0, 4000) });
    } else {
      await work('question', { runId, attempt, text: 'Who is the audience? / Für wen ist der Entwurf?' });
    }
  }
  await sleep(2500);
}
