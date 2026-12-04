import { describe, expect, it } from 'vitest';
import { detectHazard } from '../src/services/hazard-check.js';

describe('detectHazard', () => {
  it.each([
    ['I smell gas in the kitchen', 'gas_or_carbon_monoxide'],
    ['It smells like rotten eggs by the stove', 'gas_or_carbon_monoxide'],
    ['Our CO detector keeps going off', 'gas_or_carbon_monoxide'],
    ['There is smoke coming from the furnace', 'fire_or_collapse'],
    ['Part of the ceiling collapsed after the leak', 'fire_or_collapse'],
    ['The outlet is sparking', 'electrical'],
    ['My son got a shock from the dryer', 'electrical'],
    ['A pipe burst and the basement is flooding', 'flooding'],
    ['Water is pouring through the light fixture', 'flooding']
  ])('flags "%s"', (text, hazard) => {
    expect(detectHazard(text)).toBe(hazard);
  });

  it.each([
    'My gas water heater is making a noise',
    'The kitchen faucet drips a little',
    'I need a quote for a new fireplace insert',
    'Can someone check my breaker panel next week'
  ])('does not flag routine request "%s"', text => {
    expect(detectHazard(text)).toBeUndefined();
  });
});
