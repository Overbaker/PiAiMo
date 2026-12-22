// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;

namespace AiMo.Common.Execution
{
    /// <summary>Both session endpoints share the same admission order and cancellation/report boundary.</summary>
    public static class HostExecutionBoundary
    {
        public static ExecutionReport Execute(
            ExecutionRequest request,
            Func<Guid, CancellationTokenSource, IDisposable> registerCancellation,
            Func<ExecutionRequest, ExecutionCancellationScope, ExecutionReport> execute)
        {
            if (request == null || request.Target == null || request.RunId == Guid.Empty
                || request.SchemaVersion != ControlSchema.ExecutionV2 || request.DeadlineUtc == default)
            {
                return ExecutionReport.Fault(request?.RunId ?? Guid.Empty, ExecutionStatus.Failed,
                    SkillErrorCodes.InvalidRequest, "A legal execution frame requires schema, RunId, target and DeadlineUtc.");
            }
            using (var cancellation = new ExecutionCancellationScope(request.DeadlineUtc))
            {
                IDisposable registration;
                try { registration = registerCancellation(request.RunId, cancellation.ExternalSource); }
                catch (DuplicateRunRegistrationException ex)
                {
                    return ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed,
                        SkillErrorCodes.InvalidRequest, ex.Message);
                }
                using (registration)
                try
                {
                    // A remembered cancel is consumed by Register before target checks, leases or UI work.
                    cancellation.Token.ThrowIfCancellationRequested();
                    return cancellation.Normalize(execute(request, cancellation));
                }
                catch (OperationCanceledException)
                {
                    return cancellation.CancelledReport(request.RunId);
                }
                catch (Exception ex)
                {
                    return cancellation.Normalize(ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed,
                        SkillErrorCodes.RuntimeFailed, ex.ToString()));
                }
            }
        }
    }
}
