# 提交约定

提交信息用 Conventional Commits，主题用中文，一句话说清改了什么：

```
<type>(<scope>): <主题>
```

`type` 只用这几种：

- `feat`：用户能感知的新能力
- `fix`：修正行为
- `refactor`：不改变行为的整理
- `perf`：性能
- `docs`：文档、截图、验收记录
- `test`：测试与基准
- `chore`：构建、依赖、脚本、发布

`scope` 使用本仓库模块名：

- `pane`：面板 UI、`pane:` 协议、主题、草稿篮
- `runner`：Python 微信执行端、安装与启动脚本
- `build`：Vite、校验、打包、安装脚本、CI
- `docs`：README、契约、验收与排错文档

写法：

- 主题不超过 40 个汉字，不加句号，不用 emoji。
- 一个提交只做一件事；面板、执行端、构建、文档分开提交。
- 正文只在需要解释“为什么”时写，两三行说清取舍，不要复述 diff。
- `site/`、`dist/`、`node_modules/`、`shots/`、`runner/.venv/`、`*.egg-info/` 不入库。
- 改版本时同时改 `package.json`、`plugin/plugin.json` 和 `runner/pyproject.toml`；前两者必须一致。
- 破坏性协议变更升 minor，并在 `CHANGELOG.md` 写清迁移方式。

示例：

```
feat(pane): 增加演练与真实两档发送方式
feat(runner): 执行端通过回环 HTTP 领取任务
fix(pane): 草稿篮改走宿主隔离存储
docs: 补充执行端安装与真实发送边界
```
