import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ApplyRecipeDto, JobIdParamDto } from '../dtos/setup.dto';
import { MAX_INPUT_STRING_LENGTH } from '../setup.constants';
import { isRecipeInputs } from './recipe-inputs';

describe('isRecipeInputs', () => {
  it('accepts every value type a recipe form produces', () => {
    expect(
      isRecipeInputs({
        timezone: 'Africa/Lagos',
        extras: ['htop', 'jq'],
        port: 2222,
        auto_reboot: true,
      }),
    ).toBe(true);
    expect(isRecipeInputs({})).toBe(true);
  });

  it("lets a site's hand-edited Nginx configuration be longer than other text", () => {
    const conf = 'server {}\n'.repeat(500);
    expect(conf.length).toBeGreaterThan(MAX_INPUT_STRING_LENGTH);
    expect(isRecipeInputs({ custom_config: conf })).toBe(true);
    expect(isRecipeInputs({ domain: conf })).toBe(false);
    expect(isRecipeInputs({ custom_config: 'x'.repeat(64 * 1024 + 1) })).toBe(
      false,
    );
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a nested object', { a: { b: 1 } }],
    ['a fraction', { size: 1.5 }],
    ['an upper-case name', { Timezone: 'UTC' }],
    ['a list of numbers', { extras: [1, 2] }],
    ['a huge string', { name: 'x'.repeat(MAX_INPUT_STRING_LENGTH + 1) }],
    [
      'too many inputs',
      Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`i${i}`, true])),
    ],
  ])('rejects %s', (_label, value) => {
    expect(isRecipeInputs(value)).toBe(false);
  });
});

describe('ApplyRecipeDto', () => {
  const hash = 'a'.repeat(64);

  it('passes a well-formed apply', () => {
    const dto = plainToInstance(ApplyRecipeDto, {
      inputs: { timezone: 'UTC' },
      planHash: hash,
    });
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.inputs).toEqual({ timezone: 'UTC' });
  });

  it('rejects a missing or malformed plan hash', () => {
    for (const planHash of [undefined, 'abc', 'Z'.repeat(64)]) {
      const dto = plainToInstance(ApplyRecipeDto, { inputs: {}, planHash });
      expect(validateSync(dto).map((e) => e.property)).toEqual(['planHash']);
    }
  });

  it('rejects inputs that are not a flat map', () => {
    const dto = plainToInstance(ApplyRecipeDto, {
      inputs: { a: { b: 1 } },
      planHash: hash,
    });
    expect(validateSync(dto).map((e) => e.property)).toEqual(['inputs']);
  });
});

describe('JobIdParamDto', () => {
  it('accepts helper job ids only', () => {
    const ok = plainToInstance(JobIdParamDto, { id: '20261222-140501-a1b2c3' });
    const bad = plainToInstance(JobIdParamDto, { id: '../journal' });
    expect(validateSync(ok)).toHaveLength(0);
    expect(validateSync(bad)).toHaveLength(1);
  });
});
