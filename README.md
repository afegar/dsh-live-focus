# dsh-live-focus

**只有你正在看的那个对话，才能操作桌面。**

上一个项目 [FileScope](https://github.com/afegar/FileScope) 把整台电脑的文件变成一张能旋转、
能缩放的 2D/3D 星图——它回答的是**「我的硬盘上有什么」**。

这一个回答的是另一半：**「它现在正在动什么」**。

装上桌面操作插件以后，agent 可以真的去点你的窗口、移动鼠标、往输入框里打字。
问题是——DSH 可以同时开着好几个对话：一个跑了很久的任务、一个定时任务、一个 goal 续跑、
一个 Agent Team 成员。它们**每一个都能调桌面工具**。你在 A 对话里读东西，后台的 B 对话
可能正在你的屏幕上点来点去。

`dsh-live-focus` 就做一道闸门：**只有界面上打开的那个对话能操作桌面，其他对话一律被拒绝**，
并且告诉模型「请用户切回本对话再试」。

> 它不提供任何桌面能力，只**收回**权限。所以它不会让 agent 变得更能干，只会让它更守规矩。

---

## 它怎么知道你在看哪个对话

Web 客户端在会话作用域的 `conversation.composer.dock` 槽位挂了一个**零尺寸**组件，
框架会把当前绑定的 `sessionId` 传给它：

- 你打开某个对话 → 组件挂载 → 上报这个会话 id；
- 你切到另一个对话 → 旧组件卸载（上报空）、新组件挂载（上报新 id）；
- 上报带**单调序号**，所以切会话时旧组件的延迟清理不会覆盖新会话。

Host 记住这个身份，然后在工具执行前判定。

---

## 判定顺序

| # | 条件 | 结果 |
|---|---|---|
| 1 | `enabled: false` | 不管 |
| 2 | 工具名不以配置的前缀开头（默认 `mcp__wincu__`） | 不是桌面调用，不管 |
| 3 | 还没有任何对话上报（比如刚装完、页面没刷新） | 按 `unknownActive` 处理，默认**放行** |
| 4 | 调用方就是上报的那个对话 | 放行 |
| 5 | 调用方是它的子代理，且开了 `allowChildSessions` | 放行 |
| 6 | 其余情况 | **拒绝**，回复里带当前活动对话尾号 |

拒绝文案会明确告诉模型：让用户切回本对话，或者改用文件、命令行把事做完。
这样被拦的对话不会死循环重试，而是换一条路。

---

## 安装

插件市场还没上架，先本地装：

```bash
dsh plugin --profile web add /绝对路径/dsh-live-focus
```

桌面端（DeepSeek Harness Desktop）把 profile 换成 `desktop`：

```bash
dsh plugin --profile desktop add /绝对路径/dsh-live-focus
```

也可以直接在桌面端 **插件 → 添加插件** 里选这个目录。装完**刷新一次页面**，
客户端那一半才会注册、开始上报。

> 部分 DSH 版本会拒绝在终端里操作 `desktop` profile（提示由 Electron 应用独占管理），
> 这时改用桌面端的插件页安装即可。

---

## 像人一样操作（0.6.0：两个工具）

闸门只管「谁能动手」，这一层管「动得像不像人」：不用后台消息、不走剪贴板粘贴，
真的移动指针、真的逐键输入。

**全部功能收在一个工具里**，用 `action` 选：

| `action` | 它做什么 |
|---|---|
| `position` | 读指针当前的物理像素坐标 |
| `move` | 沿三次贝塞尔曲线移过去：带弧度、每步一点抖动、缓入缓出，默认 450ms |
| `click` | 移到位 → 停 90~210ms → 按下 → 停 55~125ms → 松开；`count: 2` 是自然双击 |
| `type` | 带 `x`/`y`：先移过去、点进输入框、等输入态，再匀速逐字输入 |
| `key` | 按一个虚拟键（13 回车 / 9 Tab / 27 Esc），按住约 25ms |
| `goto` | 点地址栏 → 全选原有内容 → 输入网址 → 回车 → 等待 → 回报落地页标题（0.6.1 新增，堵住“只在地址栏打字却没进站”的缺口） |
| `status` | 返回当前活动对话与放行/拒绝计数（原 `live_focus_status`） |

第二个工具只有收尾：`human_cleanup_windows`。

**先聚焦再输入**：`human_action {action:"type", x, y, text}` 时，指针先**用约 520ms 肉眼可见地划到输入框**、点一下、
**等焦点真的落在输入控件上**（UIA 的 Edit/Document/TextPattern；拿不到就用 I 形光标兜底），
才开始敲第一个键。

**匀速，而且看得见过程**：短文本约 **1.6 秒**、长内容约 **5.5 秒**（`typingShortMs` / `typingLongMs`，
分界 `typingShortTextLimit`，默认 24 字符），每个键的间隔固定，不再忽快忽慢。

浏览器里推荐这样串：取到元素坐标 → `human_action {action:"type", x, y, text}` 一步完成聚焦与输入 →
`human_action {action:"key", vk:13}` 提交。人看到的是指针划过去、输入框亮起来、字一个个出现。

实现上是一个常驻的 Windows PowerShell 子进程（`scripts/windows-input.ps1`，SendInput），
文本按 ASCII 转义传过去，避免编码问题；不经过剪贴板，也不写系统输入历史。

它和闸门共用同一条规则：`human_*` 也在 `toolPrefixes` 里，非当前对话一样被拒绝。

---

## 回合结束后收尾（0.3.0）

每一轮开始时先记下当时开着哪些窗口；这轮结束（`turn/end`）时，对两类窗口做收尾：
**这一轮新出现的窗口**，以及**这一轮指针真正点过/输入过的窗口**。

| `cleanupAfterTurn` | 行为 |
|---|---|
| `minimize`（默认） | 全部最小化，桌面立刻干净，但东西还在 |
| `close` | **这一轮才出现**的窗口直接关闭（`WM_CLOSE`，应用仍可弹保存对话框）；回合前就存在的窗口只最小化，绝不关闭 |
| `off` | 什么都不做 |

三条边界：

- **只对你当前打开的那个对话生效**：后台对话、子代理、定时任务跑完不动你的桌面。
- **不碰**：DSH 自己的窗口、任务栏/桌面等外壳窗口、没有标题的辅助窗口；一轮最多处理 12 个。
- 你在回合里**自己**开的窗口也会被算作“新出现”的窗口。介意的话设 `cleanupOnlyTouched: true`，
  就只处理 agent 真正点过/输入过的窗口。
- 即使插件在回合中途重载、丢失了“回合开始时的窗口基线”，只要这一轮指针点过/输入过某个窗口，
  它仍然会在回合结束时被收走。
- 收尾之后**回到 DeepSeek Harness**：把 DSH 窗口提到最前（`returnToHarness`，默认开）。

也可以让 agent 手动触发一次：`human_cleanup_windows`。

---

## 配置

用户 profile 的 `cordis.patch.yml`：

```yaml
- id: live-focus
  name: dsh-live-focus
  config:
    enabled: true
    toolPrefixes: ["mcp__wincu__", "human_"]
    unknownActive: allow
    typingCharsPerSecond: 7.5
    typingMinDurationMs: 2500
    typingShortMs: 1600
    typingLongMs: 5500
    cleanupAfterTurn: minimize
    cleanupOnlyTouched: false
    returnToHarness: true
```

| 键 | 默认 | 含义 |
|---|---|---|
| `enabled` | `true` | 关掉闸门但保留安装 |
| `toolPrefixes` | `["mcp__wincu__", "human_"]` | 哪些工具名算「桌面操作」 |
| `unknownActive` | `"allow"` | 还没上报时的态度：`allow` / `deny` |
| `activeTtlMs` | `0` | 上报多久后失效（毫秒），`0` 表示一直有效 |
| `allowChildSessions` | `false` | 是否放行活动对话的子代理 |
| `typingCharsPerSecond` | `7.5` | `human_type` 的默认打字速度 |
| `typingMinDurationMs` | `2500` | 一次输入至少持续多久（毫秒） |
| `typingShortMs` | `1600` | 短文本的目标输入时长 |
| `typingLongMs` | `5500` | 长内容的目标输入时长 |
| `typingShortTextLimit` | `24` | 多少字符以内算“短文本” |
| `cleanupAfterTurn` | `"minimize"` | 回合结束怎么处理这一轮用过的窗口：`minimize` / `close` / `off` |
| `cleanupOnlyTouched` | `false` | 只处理 agent 真正点过/输入过的窗口，忽略其他新出现的窗口 |
| `returnToHarness` | `true` | 收尾后把 DSH 窗口提到最前 |

`config` 是**整体替换**，不是深合并——只写你要改的键会把其余键恢复默认，所以把要用的都列上。

---

## 看状态

两种方式：

- 工具：让 agent 调 `human_action {action:"status"}`，返回当前活动会话与放行/拒绝计数。
- 路由：`GET /api/live-focus/active`

```json
{
  "enabled": true,
  "activeSessionId": "session-7c6245bc-3ade-44ce-982d-00db8b659cc5",
  "reportedAt": 1797108118642,
  "allowed": 12,
  "denied": 3,
  "unknownActive": "allow"
}
```

`denied` 从 0 变正数，就说明真的有别的对话来敲过门、被挡回去了。

---

## 和桌面操作插件一起用

推荐搭配 [`dsh-computer-use-win`](https://awesome-dsh-plugin.com/p/Yu-tao-Li/dsh-computer-use-win/)：
它的工具名是 `mcp__wincu__*`，正好是本插件默认拦的那一组。

再配合它的「工作方式 → 前台操作（fast）」，就是完整的观感：

- 你正在看的对话操作时，目标窗口被抬到最上层、留在那里；
- 你看不见的对话，连碰都碰不到桌面。

---

## 限制（说清楚，不美化）

- **一个页面只有一份上报**。同时开两个窗口各看一个对话时，后上报的赢，没有按窗口仲裁。
- 路由本身没有 DSH 的访问校验。POST 必须带 `x-live-focus: 1`，这让跨站请求变成需要预检的请求，
  普通网页写不进来；但它是本机回环服务，不是公网鉴权。
- 空白/新建会话不渲染对话，也就没有上报，此时由 `unknownActive` 决定。
- 拒绝是给模型看的文本，不是弹窗。它不会打断你。
- 客户端半个只在 Web 界面生效；其他界面下 Host 半个照常存在。

---

## 相关项目

- [FileScope](https://github.com/afegar/FileScope) —— Windows 文件大小实时监控 + 2D/3D 星图（上一个项目）
- [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com/) —— DSH 插件目录

## 许可

MIT


## 0.8.0 — 零 Token 文件驱动 + 代码弹窗

- 插件不再向模型注册任何工具，**每次请求 0 token**；控制走文件：
  `.live-focus/job.json`（`{id, actions:[...]}`）→ 插件执行 → `result.json`。
- 动作：`move` / `click` / `type`（mode text 10 cps、code 20 cps）/ `key` / `goto` /
  `show` / `cleanup` / `status` / `position`。
- `goto` 等页面真正加载完成（标题离开“正在加载”），错误页自动 F5 最多 3 次，
  返回 `settled` / `reloaded` / `changed`。
- `show` 打开一个独立弹窗，以 20 字/秒逐字展示要写入的代码；回合结束一并收尾。
- 指针 ~80ms 到位（忙等计时，绕开 Start-Sleep 的 15ms 粒度），到达后 6–16ms 点击。
