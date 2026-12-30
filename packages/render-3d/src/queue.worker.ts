/**
 * The queue of a city's parts, for buildPartsInWorkers: given a port to each
 * scene worker, it answers each worker's ask with the next number in line.
 * The workers count past the last job themselves.
 */
interface Scope {
  onmessage: ((event: MessageEvent<readonly MessagePort[]>) => void) | null;
}

const scope = self as unknown as Scope;
let next = 0;

scope.onmessage = ({ data }) => {
  for (const port of data) {
    port.onmessage = () => {
      port.postMessage(next++);
    };
  }
};
