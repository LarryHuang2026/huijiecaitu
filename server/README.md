# 独立会员服务

服务端使用 Node.js 24、内置 SQLite 和环境变量配置。扩展与服务通过 HTTP API 交互，支持在其他产品中复用认证、设备、授权和支付模块。生产环境使用 HTTPS 反向代理并持久化 SQLite 文件。当前支付适配器定义了参考 JSON 协议，必须按实际聚合支付商接口实现并完成验签、退款和关单联调后才能收取真实费用。

复用时，可以为每个产品独立部署此服务并使用独立数据库、签名密钥和功能标识；客户端按 API 接入并验证对应的公钥。当前实现不是多租户账号平台，不会自动隔离同一个数据库中的多个产品，也不会自动共享各产品的会员权益。其他产品如果需要不同价格或套餐，还需调整服务端套餐定义及其客户端展示。

## 配置

以下值均通过服务运行环境设置，不写进仓库或扩展包：

- `NODE_ENV=production`：禁止 mock 邮件和支付。
- `HOST`、`PORT`、`SQLITE_PATH`：监听地址、端口和数据库路径。默认监听本机。
- `AUTH_HMAC_SECRET`、`GRANT_HMAC_SECRET`：各至少 32 字节，分别用于验证码和待认领授权标识。
- `ADMIN_API_TOKEN`：至少 32 字节，管理员独立令牌。
- `LICENSE_PRIVATE_KEY`：Ed25519 PKCS#8 PEM，`LICENSE_KEY_ID` 为对应公钥编号。
- `LICENSE_FEATURES`：逗号分隔的功能标识，默认 `shop_download`。独立产品部署时可配置为自己的功能列表。
- `MAX_DEVICES`：设备上限，默认 2。
- `EMAIL_DAILY_LIMIT`、`IP_DAILY_LIMIT`：验证码每日限额，默认分别为 10 和 500；反向代理配置错误会使多个用户共用代理的 IP 限额。
- `VERIFY_IP_LIMIT`：单个 IP 每 10 分钟的验证码验证次数，默认 60；部署时需要结合共享网络流量调整。
- `OFFLINE_GRACE_DAYS`：离线授权天数，默认 7，最大 7。
- `TRUSTED_PROXIES`：可信反向代理的 IP 地址，以逗号分隔。仅这些直接连接的地址可以提供 `X-Forwarded-For`；代理必须覆盖客户端提供的转发头。未设置时直接使用连接地址。
- `MAIL_PROVIDER=http`、`MAIL_API_URL`、`MAIL_API_TOKEN`、`MAIL_FROM`：HTTPS 发信接口。请求为 JSON 的 `from`、`to`、`subject`、`text` 字段，需按实际邮件服务接口调整。
- `MAIL_PRODUCT_NAME`：验证码邮件的产品名称，默认“绘界采图”。其他产品复用时可独立配置。
- `PAYMENT_PROVIDER=aggregator`、`PAYMENT_GATEWAY_URL`、`PAYMENT_MERCHANT_ID`、`PAYMENT_SECRET`、`PAYMENT_NOTIFY_URL`、`PAYMENT_SIGNATURE=hmac-sha256`：参考聚合网关协议。可配置 `PAYMENT_QUERY_URL` 和 `PAYMENT_CLOSE_URL`；下单、查询与关单响应按原始 JSON 的 HMAC-SHA256 签名验证，均需返回匹配的商户号、订单号、金额、币种和渠道（关单响应需返回匹配的渠道订单号）。`PAYMENT_NOTIFY_SUCCESS` 和 `PAYMENT_NOTIFY_CONTENT_TYPE` 用于配置成功回调应答（默认 `success`、`text/plain`）。真实渠道需要单独核对商户文档。

本地开发可使用 `MAIL_PROVIDER=mock` 和 `PAYMENT_PROVIDER=mock`，并配置至少 32 字节的 `MOCK_PAYMENT_SECRET`。mock 邮件收件箱仅供进程内测试，生产禁止使用。启动 `node server/src/index.js`，运行测试 `node --test server/test/*.test.js`。

## 服务器部署准备

在已核实 SSH 主机公钥指纹并确认现有服务、域名和端口后，再进行部署。不要直接覆盖 `tooldix.com` 现有网站或其 `/api/` 路由；如果选择独立子域名，先配置 DNS 和 HTTPS 证书，并将扩展构建地址及支付回调地址设为该来源。上线前还必须按所选邮件与支付服务商的真实协议完成适配和联调。

确认 Node.js 24、持久化目录及端口后，以独立、低权限的服务账户运行服务，默认只监听 `127.0.0.1`。由现有 HTTPS 反向代理转发会员服务的 `/api/` 请求；代理必须覆盖客户端提供的转发头，并仅将它自己的地址加入 `TRUSTED_PROXIES`。根据服务器实际服务管理方式安全注入上面的环境变量，不要提交密钥或复制到扩展包，也不要把密钥写到命令行或日志。systemd 的 `Environment=` 和 `EnvironmentFile=` 可能通过管理接口暴露环境变量，仅限制配置文件权限不足以保护密钥；应先评估服务器上的本地访问权限和安全的凭据注入方式，再确定具体服务配置。

确认配置后，使用 systemd 的配置检查和服务状态命令核对启动结果；`GET /healthz` 可检查服务与数据库连接，收到 SIGTERM 时服务等待当前请求和对账结束后关闭数据库。先在隔离环境演练邮件、支付回调和恢复流程，再安排真实支付和发信的人工验收。SQLite 采用 WAL 模式；备份应通过 SQLite 在线备份机制或在停止服务后进行，不能只复制运行中的主数据库文件。验证备份可恢复后，再接入实际流量。

扩展的 `membership-config.js` 需要配置实际 API 来源及与私钥匹配的 Ed25519 SPKI 公钥。该文件只包含公钥；私钥和真实密钥绝不打包扩展。当前公钥为空，会员授权不可用于生产。

## 其他产品接入

1. 为产品单独部署服务并设置独立的 `SQLITE_PATH`、认证和管理员密钥、Ed25519 密钥对、`LICENSE_FEATURES` 和 `MAIL_PRODUCT_NAME`。默认套餐固定为 `yearly_99`，价格是 9900 分；修改套餐须同时调整服务端订单规则和产品界面。
2. 客户端生成并保存随机 UUID 设备标识。调用 `POST /api/auth/email/send`，提交 JSON `{"email":"用户邮箱"}`；再以 `POST /api/auth/email/verify` 提交 `email`、`code` 和 `device_id`。妥善保存返回的 `token`、`userId`、`deviceId`；后续请求使用 `Authorization: Bearer <token>`。
3. 使用 `POST /api/orders` 提交 `{"plan":"yearly_99","channel":"wechat"}`（或 `alipay`），展示返回的 `qrContent`，并通过 `GET /api/orders/:id` 查询状态。`POST /api/orders/:id/reconcile` 用渠道查询恢复尚未确认的订单；实际渠道必须实现已验证的查单协议。免年费用户可用 `POST /api/licenses/redeem` 提交 `code`。
4. 调用 `POST /api/licenses/refresh` 获取签名授权。`license` 中的 `payload` 是原始 JSON 字节的 base64url，`signature` 是对应 Ed25519 签名的 base64url，`kid` 用于选择公钥。客户端须先验证签名，再核对账号、设备、会话、有效期、离线截止时间、时钟回拨和所需功能，不能依赖未签名的本地会员标记。可参考仓库中的 `license.js` 和 `membership-client.js`；其中 Chrome 存储等浏览器集成需要按目标平台替换。
5. 使用 `GET /api/devices`、`DELETE /api/devices/:id` 管理设备，使用 `POST /api/auth/logout` 退出。注销账号前，先发送新的邮箱验证码，再用 `DELETE /api/account` 提交 `code`。超过设备数时的管理会话只能进行设备管理；解绑旧设备后，调用 `POST /api/devices/bind` 获取完整会话。

服务端的管理员接口使用独立令牌，禁止将该令牌放入任何客户端。支付回调只接受由支付适配器验签并核对订单的通知；参考适配器并不代表已对接真实支付商。
每个账号每小时最多创建 10 个订单；未完成的订单需要先查询或由支付渠道确认关闭，才能创建下一单。

## 管理

CLI 使用 `MEMBERSHIP_API_URL` 和 `ADMIN_API_TOKEN` 环境变量，例如：

```sh
node server/scripts/admin.js grant email user@example.com 365 "内测用户" beta
node server/scripts/admin.js codes 10 365 "内测" beta
node server/scripts/admin.js import ./grants.csv
node server/scripts/admin.js licenses beta
node server/scripts/admin.js licenses beta 1000 1000
node server/scripts/admin.js pending beta
node server/scripts/admin.js revoke-tag beta "内测结束"
```

`grant` 的类型为 `email`、`user_id` 或 `device_id`，天数可用 `permanent`。设备授权必须在 CLI 的标签参数后提供接收者邮箱，例如 `grant device_id 设备码 365 备注 beta user@example.com`；只有该邮箱完成验证码登录后才能绑定和领取，已绑定设备的邮箱也必须匹配。旧版本缺少邮箱约束的待领取设备授权不再生效，需要重新签发。CSV 列为 `identifier,type,plan,expires_in_days,note,tag`，设备授权行另需 `email` 列；`plan` 为 `admin_free`，空天数表示永久。单行错误独立返回。兑换码只在生成时返回，应通过安全渠道交付。

用户、授权、待领取授权和审计查询默认每页最多 1000 条，响应中的 `next_offset` 非空时可继续查询。CLI 的 `users` 和 `audit` 接收 `offset limit`，`licenses` 和 `pending` 接收 `tag offset limit`（不筛选标签时传空字符串）。待领取记录不返回邮箱或设备标识的摘要，`expired` 标记其是否已过期。查询期间若有新记录插入，基于偏移量的页边界可能发生变化；需要完整导出时应在记录稳定时逐页核对。

按用户吊销时，会同时取消该账号邮箱和设备对应的待领取授权，避免之后重新生效。按授权编号可以取消待领取授权；按标签吊销还会取消同标签的未使用兑换码。返回结果分别列出已吊销、已取消待领取授权和已取消兑换码的数量。

管理员可用 `orders`、`incidents` 查询订单及已验证但未匹配的支付通知，用 `reconcile-order 订单号` 向渠道查单补发授权，用 `close-order 订单号` 请求渠道确认关闭。两者都不允许绕过渠道验证手动标记付款。建议在反向代理中限制 `/api/admin/` 的访问来源；管理员令牌仍须保密。设备待领取授权的有效期从管理员创建时开始计算。

下单响应不明时不能单凭等待时间判定订单失败。服务会在支付适配器支持查单时定期核对未完成订单；待支付订单过期五分钟后，先确认查单结果仍为待支付，再请求渠道关单，只有渠道确认关闭才会释放。关闭 `created` 订单同样必须得到渠道确认。实际支付商的“未找到”和关单语义需在接入时核实，不能把暂时查不到直接当作确认关闭。

验证码发信失败时会显示发信失败提示；由于超时无法证明邮件没有送达，已消耗的发送额度不会自动退回。IP 限流不能彻底防止使用多个来源恶意消耗某个邮箱的额度，正式运营仍需根据流量评估额外防滥用措施。

## 验收与保留

上线前配置正式域名、证书、扩展 ID、公钥、邮件 DNS（SPF、DKIM、DMARC）与支付商户，核对服务商签名及回调应答格式。以真实账号手动验收支付宝、微信支付和 QQ、163 邮箱送达。未付款且已关闭订单拟保留 90 天，审计拟保留 180 天；财务凭证按适用规定和会计分类保留，具体期限由运营主体确认。服务启动时及之后每天执行一次过期记录清理，不自动删除财务归档。SQLite 数据、备份和日志需要加密、限制访问并演练恢复。

人工验收时，先确认服务域名和证书、扩展公钥及回调地址均为正式配置，再分别向 QQ 和 163 邮箱发送验证码，检查收件箱与垃圾箱、送达时间和验证码登录。使用真实商户分别以支付宝和微信扫码支付，核对金额、渠道订单号、回调和授权状态；重复刷新订单确认不会重复续期，再按商户流程验证退款后授权失效。检查服务器日志不含验证码、令牌或密钥，并由运营主体确认财务保留期限。真实支付和发信不纳入自动化测试。

账号注销后，原账号和授权被删除，已完成订单的最小财务归档仍可接收经核验的退款通知。退款不会恢复账号或授权；退款实际操作和政策需由运营主体与支付商确定。

## 构建扩展分发包

用环境变量设置 `HUI_API_ORIGIN`、`HUI_LICENSE_PUBLIC_KEY`（base64url 编码的 Ed25519 SPKI）和可选的 `HUI_LICENSE_KEY_ID`，执行 `node scripts/build-extension.js /安全路径/huijie.zip`。脚本使用固定白名单，只打包扩展文件，拒绝非 HTTPS 的生产服务地址和无效公钥。使用本机 HTTP mock 时可追加 `--development`。它不会覆盖已有输出文件。

## 签名密钥准备

在安全目录生成密钥，不要放入仓库：

```sh
umask 077
openssl genpkey -algorithm ED25519 -out /安全目录/license-private.pem
openssl pkey -in /安全目录/license-private.pem -pubout -outform DER | node -e "const chunks=[];process.stdin.on('data',x=>chunks.push(x));process.stdin.on('end',()=>process.stdout.write(Buffer.concat(chunks).toString('base64url')+'\\n'))"
```

第二条命令只输出公钥，可用于构建配置；私钥通过安全的服务端环境注入方式设置为 `LICENSE_PRIVATE_KEY`。轮换时使用新的密钥编号，先发布能识别新公钥的客户端并安排服务端切换，再按离线宽限期与旧版客户端的实际情况保留旧密钥；当前构建脚本一次只配置一个公钥，离线用户切换时需联网刷新，不支持无中断双密钥轮换。
