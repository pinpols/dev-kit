# Python 兼容层说明

DevKit 的 Skills 模块从 Python V1.4 迁移而来，部分文件保留 Python 语义是为了让冻结的黄金语料和既有报告格式继续可复现。它们不是遗留实现，也不是可以随意删除的“翻译层”；改动前必须确认黄金语料与 `test/skills-*.test.ts` 仍通过。

## 边界总览

| 文件 | 职责 | 允许依赖 | 禁止事项 |
|---|---|---|---|
| `src/modules/skills/pyjson.ts` | 复刻 `json.loads()`：接受 `NaN`/`Infinity`，拒绝字符串控制字符，错误带 `{msg, lineno, colno}` | `node:*` | 引入第三方 JSON 库、放宽错误位置 |
| `src/modules/skills/pyutil.ts` | `pathlib` / `os.walk` / Python 字符串排序语义：路径比较、`pyRepr`、目录遍历、`isOsError` | `node:*`、`models.ts` | 用 `localeCompare` 替换码点排序、改变 `os.walk` 顺序 |
| `src/modules/skills/models-primitives.ts` | 纯值工具：`Dict`/`Json` 类型、严重度顺序、`pyRepr`/`pyStr`/`pySplit`、`maxSeverity` | 无（不导入 `models.ts`） | 导入 I/O 或 `models.ts`（会形成循环） |

`models.ts` 是公开 barrel，重新导出 `models-primitives.ts` 的类型与函数；领域模型按 `models-enums`、`models-coerce`、`models-finding`、`models-engine`、`models-source`、`models-audit` 拆分，序列化仍以 `models.ts` 为唯一入口。

## 为什么保留 Python 语义

1. **黄金语料是行为基线**。`test/fixtures/golden/corpus.json` 记录 V1.4 的输出形状与文本。JSON 解析错误消息、路径排序和 `repr` 转义都参与其中，换成 JS 默认行为会产生无意义的差异。
2. **报告可复核**。证据文件里的字段顺序、空值表示和严重度比较沿用 Python 版本，便于把新旧输出逐项对照。
3. **迁移期双引擎回放**。`scripts/golden-accept.ts --check` 和 `GOLDEN_ALL=1 bun test test/golden.test.ts` 都依赖这些原语保持稳定。

## 修改规则

- 只修兼容层自身的一个语义时，先补一个能在旧实现上失败的测试，再改实现，最后跑黄金语料。
- 不要为了“更 TypeScript”而替换排序、转义或错误消息；确有收益时单独提 ADR，并说明语料更新范围。
- `pyutil.ts` 只接受字符串路径，不引入 `URL` 或 `pathlib.Path` 对象；所有文件系统调用仍需遵守只读/策略边界。
- `pyjson.ts` 的解析结果只用于读取缓存、计划和清单。不得把用户输入当作可信 JSON 直接写入报告。

## 已知差异

- 帮助文本与 argparse 输出不逐字节兼容（设计 §17.12），黄金语料对 `help_root` 等用例只比较退出码。
- Python 的 `ThreadPoolExecutor` 已替换为 `audit-engines.ts` 中的异步并发池，键盘中断改为 `AbortSignal`；这不改变产物，但调用方不能再依赖线程局部状态。
- 浮点格式化和时区名称按 Bun 运行时输出，极端边界值可能与 CPython 不同；语料只覆盖实际使用到的格式。
