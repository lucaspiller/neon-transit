import { describe, expect, it } from 'vitest';
import { TICKS_PER_HOUR } from '@neon-transit/core';
import { parsePlayScript } from './play.ts';

describe('parsePlayScript', () => {
  it('reads every step, skipping comments but keeping #selectors', () => {
    const steps = parsePlayScript(
      [
        '# build a line',
        'tool line',
        'click 10 20.5',
        'tap 800 600 shift',
        'click bus 2',
        'key Enter',
        'press #depot-buy 3  # buy three',
        'press #panel-line-0 [data-act=openBus]',
        'hover #line-remove',
        'drag .card>header 300 -200',
        'wait 30m',
        'until 17:30',
        'view 1500,1500,2000',
        'look 1590,1370,20 1630,1396,8',
        'view all',
        'mode city',
        'shot rush',
        'shot',
      ].join('\n'),
      'x.play',
    );
    expect(steps).toEqual([
      { kind: 'tool', tool: 'line' },
      { kind: 'click', x: 10, y: 20.5, shift: false },
      { kind: 'tap', x: 800, y: 600, shift: true },
      { kind: 'clickBus', bus: 2 },
      { kind: 'key', key: 'Enter' },
      { kind: 'press', selector: '#depot-buy', times: 3 },
      { kind: 'press', selector: '#panel-line-0 [data-act=openBus]', times: 1 },
      { kind: 'hover', selector: '#line-remove' },
      { kind: 'drag', selector: '.card>header', dx: 300, dy: -200 },
      { kind: 'wait', ticks: Math.round(TICKS_PER_HOUR / 2) },
      { kind: 'until', time: '17:30' },
      { kind: 'view', focus: { x: 1500, y: 1500, span: 2000 } },
      { kind: 'look', eye: [1590, 1370, 20], target: [1630, 1396, 8] },
      { kind: 'view', focus: undefined },
      { kind: 'mode', mode: 'city' },
      { kind: 'shot', name: 'rush' },
      { kind: 'shot', name: undefined },
    ]);
  });

  it('reads profile steps', () => {
    expect(
      parsePlayScript('profile start\nprofile start trace\nprofile stop depot', 'x.play'),
    ).toEqual([
      { kind: 'profile', start: true, trace: false },
      { kind: 'profile', start: true, trace: true },
      { kind: 'profile', start: false, name: 'depot' },
    ]);
    expect(() => parsePlayScript('profile go', 'x.play')).toThrow('profile must be start or stop');
  });

  it('reads memory steps', () => {
    expect(parsePlayScript('memory\nmemory city', 'x.play')).toEqual([
      { kind: 'memory', name: undefined },
      { kind: 'memory', name: 'city' },
    ]);
  });

  it('reads sleep and throttle', () => {
    expect(parsePlayScript('sleep 600\nthrottle 4', 'x.play')).toEqual([
      { kind: 'sleep', ms: 600 },
      { kind: 'throttle', rate: 4 },
    ]);
    expect(() => parsePlayScript('throttle 0.5', 'x.play')).toThrow('throttle needs a number');
    expect(() => parsePlayScript('sleep', 'x.play')).toThrow('sleep needs a number');
  });

  it('names the line of a bad step', () => {
    expect(() => parsePlayScript('tool line\nfly 3', 'x.play')).toThrow(
      'x.play:2: "fly" isn\'t a step',
    );
    expect(() => parsePlayScript('wait soon', 'x.play')).toThrow('x.play:1: wait needs');
    expect(() => parsePlayScript('click 1 2 ctrl', 'x.play')).toThrow('expected "shift"');
  });
});
