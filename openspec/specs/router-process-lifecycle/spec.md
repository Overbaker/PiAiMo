# router-process-lifecycle Specification

## Purpose
定义 Router 进程的每用户单实例互斥：锁的取得与释放归属同一线程、竞争候选只有一个进入服务生命周期、持有方异常终止后可被接替，以及有界的进程结束行为，供统一 Launcher 可靠地启动与结束 Router。

## Requirements

### Requirement: Router 互斥锁在同一线程取得与释放

Router SHALL 保留每用户命名互斥单实例。互斥锁 SHALL 由同一线程取得和释放，即使进程主循环和退出流程包含异步续作；正常退出和启动失败 SHALL 释放已经取得的锁。未取得锁的候选 SHALL 不启动第二个 RouterHost。

#### Scenario: 异步退出释放锁
- **WHEN** Router 在 await 后通过另一线程发起退出
- **THEN** 锁在原持有线程释放，无跨线程释放异常，随后候选可以取得同名互斥锁

#### Scenario: 两个候选竞争
- **WHEN** 同用户同时启动两个候选
- **THEN** 只有一个候选取得锁并进入服务生命周期，落败候选不释放胜出候选的锁

#### Scenario: 持有方异常终止
- **WHEN** 前一持有线程或进程异常终止
- **THEN** 后继候选按操作系统的 abandoned mutex 语义取得单实例资格，不把异常当成另一个仍活跃的所有者
