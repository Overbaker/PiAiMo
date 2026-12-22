# 账号设备与升级

设备归属于批准连接的账号。Launcher 浏览器授权不再选择项目；Web“我的设备”在没有项目时也可使用。设备主人可在所有当前有权限的项目中使用自己的设备，新加入项目无需配对。其他项目成员不能借用设备、枚举实时目标或撤销连接；历史成果仍按项目权限共享。续作/回答由原任务发起人操作，项目成员的历史读取和取消权限保留。

设备列表 `GET /api/v1/devices` 的 `projectId` 可选；有值时额外检查用户的项目权限。配对使用 `POST /api/v1/device-pairings`，撤销使用 `DELETE /api/v1/devices/{deviceId}`。旧项目配对路由返回 404，旧批准请求带 projectId 返回契约错误，已批准但未兑换的旧授权要求重新授权。Device 响应提供 ownerPrincipalId，不再提供固定 projectId。Cloud/Web 必须协调升级；旧浏览器需刷新。

已安装 Connector 的凭据、WSS 通道、执行消息及制品路径保持兼容，本次账号归属升级不要求重新配对或重建 Windows journal。被撤销的凭据仅可恢复已分配执行结果，不能重新发现、取新输入或运行任务。

## 旧设备迁移

不要从项目成员或显示名称猜测归属。可验证的证据包括：已消费浏览器授权记录的 deviceIdentity 与设备记录精确一致，并且只对应一个有效 principalId；无法核实时由管理员确认。未知归属保持待确认，禁止新派发。已撤销历史设备也保留原记录。

发布包迁移入口（默认只读，可在线运行）：

```sh
node apps/cloud/dist/migrate-device-ownership.js --data-dir DATA_DIR --accounts ACCOUNTS_FILE
```

确认文件放在发布树之外，格式为：

```json
[{"deviceId":"已核实设备ID","principalId":"已核实账号ID","confirmedBy":"核实人及证据引用"}]
```

先用 `--confirmations FILE` 预览。正式应用前做一致性数据库与制品/会话备份，确认没有正在运行的模型循环，安排云端维护窗口；不要取消或删除未决历史执行。停止云端服务后加 `--apply`，迁移工具获取原有 Store 独占锁，在事务中保存归属。迁移保持 deviceId、凭据哈希、deviceIdentity 和执行记录；重复执行幂等。不得将未知结果视为未执行。

升级服务后确认原设备重连，先读取设备/目标；历史未决执行继续按原 ID 核查。任何宿主写验收必须另行确认目标空闲。Windows 继续沿用 AiMoOutput 和原用户数据目录。

启用后若产生了跨项目执行，不得直接切回只懂项目设备的旧服务。优先向前修复；恢复整套旧程序/备份只适用于确认没有新增执行、在飞或未决执行的情形，不覆盖 Connector journal。
