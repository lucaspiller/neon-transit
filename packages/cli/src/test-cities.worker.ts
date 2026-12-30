import { parentPort, workerData } from 'node:worker_threads';
import { generateCity } from '@neon-transit/citygen';
import { encodeCity } from '@neon-transit/citygen/city-codec.ts';

parentPort?.postMessage(encodeCity(generateCity(workerData as number)));
