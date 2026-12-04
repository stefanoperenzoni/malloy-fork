/*
 * Copyright Contributors to the Malloy project
 * SPDX-License-Identifier: MIT
 */

import type {PipeSegment} from '../../model/malloy_types';
import {activeName, isQuerySegment} from '../../model/malloy_types';
import {
  TestTranslator,
  errorMessage,
  warningMessage,
  getQueryFieldDef,
} from './test-translator';
import './parse-expects';

/*
 * A dotted reference is renamed to its full path (`b.ai` -> `b_ai`) when
 * another item of the segment wants the same name, or the name is already in
 * the output (a refined view's columns). Bare references and `name is ...`
 * keep their names.
 */

const abcd = `
  source: abcd is ab extend {
    join_one: c is ab on astr = c.astr
    join_one: d is ab on astr = d.astr
  }
`;

function segmentNames(seg: PipeSegment | undefined): string[] {
  if (seg === undefined || !isQuerySegment(seg)) {
    throw new Error('Expected a query segment');
  }
  return seg.queryFields.map(f =>
    f.type === 'fieldref' ? f.path[f.path.length - 1] : activeName(f)
  );
}

function outputNames(src: string): string[] {
  const query = new TestTranslator(src).getQuery(0);
  return segmentNames(query?.pipeline[query.pipeline.length - 1]);
}

function contested(name: string, ref: string, to: string) {
  return warningMessage(
    `More than one field in this query would be named '${name}', so ` +
      `'${ref}' was renamed to '${to}'. Write '${to} is ${ref}' to set the ` +
      'name explicitly and silence this warning.'
  );
}

function taken(name: string, ref: string, to: string) {
  return warningMessage(
    `Output already has a field named '${name}', so '${ref}' was renamed ` +
      `to '${to}'. Write '${to} is ${ref}' to set the name explicitly and ` +
      'silence this warning.'
  );
}

describe('output name auto-rename', () => {
  describe('contested names', () => {
    test('every dotted claimant is renamed, the first one too', () => {
      const src = `${abcd} run: abcd -> { group_by: b.ai, c.ai }`;
      expect(src).toLog(
        contested('ai', 'b.ai', 'b_ai'),
        contested('ai', 'c.ai', 'c_ai')
      );
      expect(outputNames(src)).toEqual(['b_ai', 'c_ai']);
    });

    test('the output names do not depend on field order', () => {
      expect(
        outputNames(`${abcd} run: abcd -> { group_by: c.ai, b.ai }`)
      ).toEqual(['c_ai', 'b_ai']);
    });

    test('each renamed column holds its own path', () => {
      const seg = new TestTranslator(
        `${abcd} run: abcd -> { group_by: c.astr, b.astr }`
      ).getQuery(0)?.pipeline[0];
      expect(seg).toBeDefined();
      for (const join of ['b', 'c']) {
        const f = getQueryFieldDef(seg!, `${join}_astr`);
        expect(f.type).toBe('string');
        expect(f.type !== 'fieldref' && 'e' in f && f.e).toMatchObject({
          node: 'field',
          path: [join, 'astr'],
        });
      }
    });

    test('a three-way collision renames every dotted reference', () => {
      const src = `${abcd} run: abcd -> { group_by: b.ai, c.ai, d.ai }`;
      expect(src).toLog(
        contested('ai', 'b.ai', 'b_ai'),
        contested('ai', 'c.ai', 'c_ai'),
        contested('ai', 'd.ai', 'd_ai')
      );
      expect(outputNames(src)).toEqual(['b_ai', 'c_ai', 'd_ai']);
    });

    test('a bare reference after a dotted one keeps its name', () => {
      const src = 'run: ab -> { group_by: b.ai, ai }';
      expect(src).toLog(contested('ai', 'b.ai', 'b_ai'));
      expect(outputNames(src)).toEqual(['b_ai', 'ai']);
    });

    test('a bare reference before a dotted one keeps its name', () => {
      const src = 'run: ab -> { group_by: ai, b.ai }';
      expect(src).toLog(taken('ai', 'b.ai', 'b_ai'));
      expect(outputNames(src)).toEqual(['ai', 'b_ai']);
    });

    test('a bare reference keeps its name among several dotted ones', () => {
      expect(
        outputNames(`${abcd} run: abcd -> { group_by: b.ai, c.ai, ai, d.ai }`)
      ).toEqual(['b_ai', 'c_ai', 'ai', 'd_ai']);
    });

    test('an explicit definition keeps its name wherever it is written', () => {
      const src = 'run: ab -> { group_by: b.ai, ai is 1 }';
      expect(src).toLog(contested('ai', 'b.ai', 'b_ai'));
      expect(outputNames(src)).toEqual(['b_ai', 'ai']);
    });

    test('a dotted reference whose name is not contested keeps it', () => {
      const src = 'run: ab -> { group_by: b.ai, astr }';
      expect(src).toTranslate();
      expect(outputNames(src)).toEqual(['ai', 'astr']);
    });

    test('names are contested across group_by and aggregate', () => {
      const src = `run: ab -> {
        group_by: b.astr
        aggregate: astr is count()
      }`;
      expect(src).toLog(contested('astr', 'b.astr', 'b_astr'));
      expect(outputNames(src)).toEqual(['b_astr', 'astr']);
    });

    test('renamed fields keep their annotations', () => {
      const seg = new TestTranslator(
        `${abcd} run: abcd -> {
          # tagged
          group_by: b.ai
          group_by: c.ai
        }`
      ).getQuery(0)?.pipeline[0];
      const f = getQueryFieldDef(seg!, 'b_ai');
      expect(f.annotations?.blockNotes?.[0]?.text).toMatch('# tagged');
    });

    test('auto-renames in select too', () => {
      const src = `${abcd} run: abcd -> { select: c.ai, b.ai }`;
      expect(src).toLog(
        contested('ai', 'c.ai', 'c_ai'),
        contested('ai', 'b.ai', 'b_ai')
      );
      expect(outputNames(src)).toEqual(['c_ai', 'b_ai']);
    });

    test('auto-renames aggregates, referenceable in having', () => {
      expect(
        `${abcd} run: abcd -> {
           aggregate: c.acount, d.acount
           having: c_acount > 0 and d_acount > 0
         }`
      ).toLog(
        contested('acount', 'c.acount', 'c_acount'),
        contested('acount', 'd.acount', 'd_acount')
      );
    });

    test('renamed fields are referenceable in order_by', () => {
      expect(
        `${abcd} run: abcd -> {
           group_by: d.ai, c.ai
           order_by: c_ai desc, d_ai
         }`
      ).toLog(contested('ai', 'd.ai', 'd_ai'), contested('ai', 'c.ai', 'c_ai'));
    });

    test('a nest has its own segment, so its names are its own', () => {
      const src = `${abcd} run: abcd -> {
        group_by: c.ai
        nest: nested is { group_by: d.ai, b.ai }
      }`;
      expect(src).toLog(
        contested('ai', 'd.ai', 'd_ai'),
        contested('ai', 'b.ai', 'b_ai')
      );
      const seg = new TestTranslator(src).getQuery(0)?.pipeline[0];
      expect(segmentNames(seg)).toEqual(['ai', 'nested']);
      const nested = getQueryFieldDef(seg!, 'nested');
      expect(nested.type).toBe('turtle');
      if (nested.type === 'turtle') {
        expect(segmentNames(nested.pipeline[0])).toEqual(['d_ai', 'b_ai']);
      }
    });

    test('a nest name contests a dotted reference', () => {
      const src = `run: ab -> {
        group_by: b.ai
        nest: ai is { group_by: astr }
      }`;
      expect(src).toLog(contested('ai', 'b.ai', 'b_ai'));
      expect(outputNames(src)).toEqual(['b_ai', 'ai']);
    });
  });

  describe('bare references cannot be renamed', () => {
    test('two bare references with the same name still error', () => {
      expect('run: ab -> { group_by: ai, ai }').toLog(
        errorMessage("Output already has a field named 'ai'")
      );
    });

    test('a bare reference and an explicit definition still error', () => {
      expect('run: ab -> { group_by: ai, ai is 1 }').toLog(
        errorMessage("Cannot redefine 'ai'")
      );
    });
  });

  describe('synthetic names', () => {
    test('a synthetic name avoids a name written earlier', () => {
      expect('run: ab -> { group_by: b_ai is 1, ai, b.ai }').toLog(
        taken('ai', 'b.ai', 'b_ai_2')
      );
    });

    test('a synthetic name avoids a name written later', () => {
      const src = 'run: ab -> { group_by: ai, b.ai, b_ai is 2 }';
      expect(src).toLog(taken('ai', 'b.ai', 'b_ai_2'));
      expect(outputNames(src)).toEqual(['ai', 'b_ai_2', 'b_ai']);
    });

    test('a synthetic name avoids a bare reference written later', () => {
      const src = `
        source: abx is ab extend { dimension: b_ai is ai + 1 }
        run: abx -> { group_by: ai, b.ai, b_ai }
      `;
      expect(src).toLog(taken('ai', 'b.ai', 'b_ai_2'));
      expect(outputNames(src)).toEqual(['ai', 'b_ai_2', 'b_ai']);
    });

    test('two paths that join to the same name get distinct names', () => {
      const src = `${abcd} run: abcd -> { group_by: c.b.ai, c_b.ai }
      `.replace(
        'join_one: d is ab on astr = d.astr',
        'join_one: c_b is ab on astr = c_b.astr'
      );
      expect(src).toLog(
        contested('ai', 'c.b.ai', 'c_b_ai'),
        contested('ai', 'c_b.ai', 'c_b_ai_2')
      );
    });
  });

  describe('refining a view', () => {
    test("a name already in the view's output moves the new reference", () => {
      const src = 'run: ab -> aturtle + { group_by: b.astr }';
      expect(src).toLog(taken('astr', 'b.astr', 'b_astr'));
      expect(outputNames(src)).toEqual(['astr', 'acount', 'b_astr']);
    });

    test('names contested within the refinement are all renamed', () => {
      const src = `${abcd} run: abcd -> aturtle + { group_by: c.ai, b.ai }`;
      expect(src).toLog(
        contested('ai', 'c.ai', 'c_ai'),
        contested('ai', 'b.ai', 'b_ai')
      );
      expect(outputNames(src)).toEqual(['astr', 'acount', 'c_ai', 'b_ai']);
    });

    test('a bare reference in the refinement keeps its name', () => {
      expect(
        outputNames('run: ab -> aturtle + { group_by: b.ai, ai }')
      ).toEqual(['astr', 'acount', 'b_ai', 'ai']);
    });
  });

  describe('wildcards', () => {
    test('names a wildcard expands to contest a dotted reference', () => {
      const src = 'run: ab -> { select: b.ai, * }';
      expect(src).toLog(contested('ai', 'b.ai', 'b_ai'));
      const names = outputNames(src);
      expect(names[0]).toBe('b_ai');
      expect(names).toContain('ai');
    });

    test('a wildcard written first leaves the dotted reference to move', () => {
      const src = 'run: ab -> { select: *, b.ai }';
      expect(src).toLog(taken('ai', 'b.ai', 'b_ai'));
      const names = outputNames(src);
      expect(names).toContain('ai');
      expect(names[names.length - 1]).toBe('b_ai');
    });

    test('a joined wildcard contests a dotted reference', () => {
      const src = `${abcd} run: abcd -> { select: c.ai, b.* }`;
      expect(src).toLog(contested('ai', 'c.ai', 'c_ai'));
      const names = outputNames(src);
      expect(names[0]).toBe('c_ai');
      expect(names).toContain('ai');
    });

    test('names a wildcard excludes are not contested', () => {
      const src = 'run: ab -> { select: b.ai, * { except: ai } }';
      expect(src).toTranslate();
      expect(outputNames(src)).toContain('ai');
      expect(outputNames(src)).not.toContain('b_ai');
    });
  });
});
