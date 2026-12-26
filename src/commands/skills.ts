/** Skills commands (port of devkit/commands/skills.py): scan / review / isolate / reports / unify / diff / verify. */
import type { Registry } from "../cli/registry.ts";
import type { CommandSpec } from "../cli/spec.ts";
import {
  registerSkillsDiffVerify,
  registerSkillsReports,
  registerSkillsScan,
} from "./skills-audit.ts";
import { registerSkillsReviewIsolate, registerSkillsUnify } from "./skills-manage.ts";

export { openWithSystem } from "./skills-common.ts";

export function registerSkills(reg: Registry): void {
  const groups = {
    skills: "Skills 安全审计（双引擎、只读、可复核）",
    "skills review": "人工复核与精确误报管理",
    "skills isolate": "可恢复隔离（计划/执行/恢复，禁止删除）",
    "skills unify": "重复 Skill 保守软链整理（默认只读预演，变更先备份）",
  };
  const add = (spec: CommandSpec) => reg.add(spec, "skills", groups);

  registerSkillsScan(add);
  registerSkillsReviewIsolate(add);
  registerSkillsReports(add);
  registerSkillsUnify(add);
  registerSkillsDiffVerify(add);
}
