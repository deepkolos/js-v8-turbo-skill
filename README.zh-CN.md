# js-v8-turbo-skill

[English](./README.md) | **简体中文**

面向 Chromium、Android WebView 与 Node.js V8 引擎的 JavaScript / TypeScript 热路径性能诊断与优化 Agent Skill，基于 `--allow-natives-syntax`、`--trace-deopt-verbose` 与 CDP V8 CPU Profiler 工作流。

已应用于 [`@deepkolos/three.wasm`](https://github.com/deepkolos/three.wasm)（WebGL2 / WASM Three.js 渲染器宿主桥接层），并通过可复现的纯 JS 开源库补丁评测案例验证效果（`eemeli/yaml`、`fast-xml-parser`、`markdown-it`）。

**[项目主页与 Intro 视频（GitHub Pages）](https://deepkolos.github.io/js-v8-turbo-skill/?lang=zh)**

## 安装

```bash
npx skills add deepkolos/js-v8-turbo-skill
```

或直接将以下提示词复制给你的 Coding Agent（Codex、Claude Code、Cursor、OpenCode）：

```text
请从 https://github.com/deepkolos/js-v8-turbo-skill 安装 v8-natives-perf skill
```

## 包含的 Skill

| Skill | 路径 | 说明 |
| :--- | :--- | :--- |
| `v8-natives-perf` | `skills/v8-natives-perf` | 诊断并修复浏览器 / WebGL / WASM 宿主桥接与 Node.js 热路径中的 V8 隐藏类与元素类型退化（`PACKED_DOUBLE_ELEMENTS -> PACKED_ELEMENTS`）、多态/超态内联缓存（Megamorphic IC）、eager deopt 与每帧 GC 抖动。 |

## 性能对比：Naive JS vs Skill 优化版 JS vs Rust WASM

基于 [v8.dev/blog](https://v8.dev/blog) 历史技术文章中的经典 V8 JIT 性能陷阱（`elements-kinds`、`fast-properties`、`maglev`）与真实渲染器回归案例构建。每个用例在计时前均严格校验三方输出完全一致。

### 移动端 Android 系统 WebView（物理真机）

- **测试环境**：Android 16 · vivo V2520A（Snapdragon 8 Elite / SM8750，`arm64-v8a`）· Android System WebView `Chrome/134.0.6998.135`（8 轮平衡轮换 × 20 reps，中位数 `ms/call`）

| 用例 | 参考来源 | Naive JS | Skill 优化 JS | Rust WASM | 吞吐提升 | 优化 JS 对比 WASM |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `elements-kind-mat4` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 8.418 ms | 1.175 ms | 0.823 ms | **+616%** | -30% vs WASM |
| `megamorphic-shape-ic` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 16.368 ms | 0.778 ms | 0.880 ms | **+2004%** | **JS 快 +13%** |
| `holey-vs-packed-array` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 4.953 ms | 1.755 ms | 1.585 ms | **+182%** | -10% vs WASM |
| `dict-mode-draw-dispatch` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 15.713 ms | 0.558 ms | 0.625 ms | **+2716%** | **JS 快 +12%** |
| `int32-smi-hash` | [v8.dev/blog/maglev](https://v8.dev/blog/maglev) | 17.935 ms | 2.360 ms | 2.358 ms | **+660%** | **0% 持平** |

### 桌面端 Node.js（Apple Silicon）

- **测试环境**：Node `v22.23.2`（`V8 12.4`）· Apple M4 Max（`darwin-arm64`）（8 轮平衡轮换 × 5 reps，中位数 `ms/call`）

| 用例 | 参考来源 | Naive JS | Skill 优化 JS | Rust WASM | 吞吐提升 | 优化 JS 对比 WASM |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `elements-kind-mat4` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 6.348 ms | 0.906 ms | 0.459 ms | **+601%** | -49% vs WASM |
| `megamorphic-shape-ic` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 11.757 ms | 0.785 ms | 0.574 ms | **+1398%** | -27% vs WASM |
| `holey-vs-packed-array` | [v8.dev/blog/elements-kinds](https://v8.dev/blog/elements-kinds) | 3.740 ms | 1.285 ms | 1.031 ms | **+191%** | -20% vs WASM |
| `dict-mode-draw-dispatch` | [v8.dev/blog/fast-properties](https://v8.dev/blog/fast-properties) | 9.167 ms | 0.383 ms | 0.389 ms | **+2293%** | **JS 快 +2%** |
| `int32-smi-hash` | [v8.dev/blog/maglev](https://v8.dev/blog/maglev) | 6.569 ms | 2.484 ms | 2.509 ms | **+164%** | **JS 快 +1%** |

本地复现（Node.js 与移动端 WebView 详见 [`benchmarks/README.md`](benchmarks/README.md)）：

```bash
node benchmarks/run-bench.mjs --diagnose
```

## 开源库优化评测案例

以下纯 JS 解析/序列化库直接产出深层嵌套 JS 对象图、AST/CST 与插件回调，极难通过 WASM FFI 改造，全部补丁均通过上游全量单测套件与类型检查。

### 1. `eemeli/yaml`

在 [`eemeli/yaml`](https://github.com/eemeli/yaml)（`528ef30d`）上验证 `v8-natives-perf`，**3,413 项上游单测**（含 YAML 1.2 Test Suite 与 JSONTestSuite）及 `eslint` 全部通过（**0 error / 0 warning**）。

测试环境：**Node v22.23.2（V8 12.4）/ Apple M4 Max**（纯净 V8，10 轮 ABBA，中位数 `ms/call`）：

| 工作负载 | Baseline | Skill 优化版 | 吞吐提升 | 正确性 |
| :--- | ---: | ---: | ---: | :---: |
| `k8s-parseAll`（45 份多文档 K8s Manifests） | 2.753 ms | 1.675 ms | **+64%** | PASS |
| `openapi-parse`（深层嵌套 OpenAPI 3.1 规范） | 3.828 ms | 2.552 ms | **+50%** | PASS |
| `lockfile-parse`（大型依赖 Map + Flow 集合） | 6.250 ms | 3.904 ms | **+60%** | PASS |
| `ci-workflow-parse`（CI Workflow + 多行块标量） | 0.978 ms | 0.630 ms | **+55%** | PASS |
| `openapi-stringify`（JS 对象图序列化为 YAML） | 4.258 ms | 1.460 ms | **+192%** | PASS |

完整诊断报告、复现脚本与 unified patch：[`case-studies/yaml-perf/README.md`](case-studies/yaml-perf/README.md)。

### 2. `fast-xml-parser`

在 [`NaturalIntelligence/fast-xml-parser`](https://github.com/NaturalIntelligence/fast-xml-parser)（`v5.12.2`，`dc321739`）上验证 `v8-natives-perf`，TypeScript 类型检查、Webpack 构建与 Jasmine 测试（**343 specs**，含 97.2 MB `large.xml` 校验）全部通过，零功能回归。

测试环境：**Node v22.23.2（V8 12.4）/ Apple M4 Max**（纯净 V8，10 轮 ABBA，中位数 `ms/call`）：

| 工作负载 | Baseline | Skill 优化版 | 吞吐提升 | 正确性 |
| :--- | ---: | ---: | ---: | :---: |
| `catalog-parse-attrs`（160 KB 高属性密度商品目录） | 7.085 ms | 2.790 ms | **+154%** | PASS |
| `rss-parse-cdata`（140 KB RSS + CDATA + 实体） | 3.271 ms | 1.163 ms | **+181%** | PASS |
| `soap-parse-ns`（130 KB 命名空间 SOAP 批处理） | 5.634 ms | 2.005 ms | **+181%** | PASS |
| `xml-validate`（160 KB `XMLValidator.validate`） | 2.968 ms | 1.333 ms | **+123%** | PASS |

完整诊断报告、复现脚本与 unified patch：[`case-studies/fast-xml-parser-perf/README.md`](case-studies/fast-xml-parser-perf/README.md)。

### 3. `markdown-it`

在 [`markdown-it/markdown-it`](https://github.com/markdown-it/markdown-it)（`v15.2.2`，`afc279eb`）上验证 `v8-natives-perf`，上游完整 `npm test`（`eslint`、4 份 Vite/Rolldown 产物、严格 `tsc`、全部 **654 项 CommonMark 0.31.2 规范测试**、**343 项 markdown-it 测试**含病态输入压力测试）全绿，**0 error / 0 warning**。

测试环境：**Node v22.23.2（V8 12.4）/ Apple M4 Max**（纯净 V8，10 轮 ABBA，中位数 `ms/call`）：

| 工作负载 | Baseline | Skill 优化版 | 吞吐提升 | 正确性 |
| :--- | ---: | ---: | ---: | :---: |
| `tech-docs`（130 KB 技术文档） | 3.600 ms | 2.126 ms | **+69%** | PASS |
| `gfm-tables`（100 KB 密集 GFM 表格，900 单元格） | 10.876 ms | 5.671 ms | **+92%** | PASS |
| `blog-typogr-linkify`（110 KB 长文 + typographer + linkify） | 4.264 ms | 2.797 ms | **+52%** | PASS |
| `chat-llm`（115 KB LLM 对话 Markdown） | 2.953 ms | 1.977 ms | **+49%** | PASS |
| `commonmark-html-refs`（90 KB 引用块 + HTML + 引用链接 + 实体） | 0.971 ms | 0.619 ms | **+57%** | PASS |

完整诊断报告、复现脚本与 unified patch：[`case-studies/markdown-it-perf/README.md`](case-studies/markdown-it-perf/README.md)。

## 快速使用

### 浏览器 / WebGL 审计（Playwright + CDP Profiler）

```bash
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --url=http://127.0.0.1:4173/ \
  --warm-ms=3000 \
  --window-ms=3000 \
  --focus=render,renderScene
```

### Node.js 审计（无需 Playwright）

```bash
node skills/v8-natives-perf/scripts/v8-audit.mjs \
  --node-entry=./bench.mjs
```

## 开源协议

MIT
