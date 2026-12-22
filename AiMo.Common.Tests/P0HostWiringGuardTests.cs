// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.RegularExpressions;
using AiMo.TestSupport;

namespace AiMo.Common.Tests;

/// <summary>
/// Source wiring complements the executable policy/fence tests: a correct primitive is ineffective
/// if a host bypasses it. These guards locate members and balanced statement/lambda regions after
/// masking comments and literals. They check ownership and ordering, not arbitrary file-wide words.
/// They do not prove Rhino/GH runtime behavior; the Windows acceptance cases remain necessary.
/// </summary>
public class P0HostWiringGuardTests
{
    [Theory]
    [InlineData("gh-boundary")]
    [InlineData("rhino-boundary")]
    [InlineData("gh-target")]
    [InlineData("gh-frozen")]
    [InlineData("documents")]
    [InlineData("selector")]
    [InlineData("snapshot")]
    [InlineData("creation")]
    [InlineData("solution")]
    [InlineData("router-scope")]
    [InlineData("editor-scope")]
    [InlineData("rhino-ui")]
    public void ProductionWiringPreservesTheP0Invariants(string rule) => Check(rule, Read(rule));

    [Theory]
    [MemberData(nameof(Mutations))]
    public void EachGuardRejectsAnInMemoryWiringRegression(
        string rule, string member, string before, string after)
    {
        string source = Read(rule);
        Check(rule, source);
        var parsed = new Source(source);
        Region region = parsed.Member(member);
        string original = source[region.Start..region.End];
        int at = original.IndexOf(before, StringComparison.Ordinal);
        Assert.True(at >= 0, $"Mutation anchor disappeared in {rule}/{member}: {before}");
        Assert.Equal(at, original.LastIndexOf(before, StringComparison.Ordinal));
        string mutated = source[..(region.Start + at)] + after + source[(region.Start + at + before.Length)..];
        Assert.NotEqual(source, mutated);
        Assert.Throws<InvalidOperationException>(() => Check(rule, mutated));
    }

    public static IEnumerable<object[]> Mutations()
    {
        yield return M("gh-boundary", "ExecuteGuarded", "HostExecutionBoundary.Execute", "OtherBoundary.Execute");
        yield return M("rhino-boundary", "ExecuteGuarded", "host.RegisterCancellation", "host.IgnoreCancellation");
        yield return M("gh-boundary", "Handle", "ExecuteGuarded(message.Request)", "Execute(message.Request)");
        yield return M("gh-target", "ExecuteRun", "if (!SessionTargetPolicy.TryNormalize", "if (runner != null && !SessionTargetPolicy.TryNormalize");
        yield return M("gh-target", "ExecuteRun", "SkillRunTargetInfo target = sessionTarget;", "SkillRunTargetInfo target = runner.CurrentTarget;");
        yield return M("gh-target", "ExecuteRun", "request.Target = normalized;", "request.Target = request.Target;");
        yield return M("gh-target", "ExecuteRun", "runner.RunSkill(request, cancellationToken, fence)", "runner.RunSkill(request, cancellationToken)");
        yield return M("gh-target", "ExecuteRun", "fence.CompleteProducer();", "fence.GetType();");
        yield return M("gh-target", "ExecuteRun", "SkillRunTargetInfo target = sessionTarget;", "SkillRunTargetInfo target = sessionTarget; LeaseKeyFor(sessionScope, target);");
        yield return M("gh-target", "ExecuteRun", "TargetKey key = LeaseKeyFor(sessionScope, target);", "GhUiThread.Dispatcher.Invoke(() => { }); TargetKey key = LeaseKeyFor(sessionScope, target);");
        yield return M("gh-target", "ExecuteRun", "if (!leases.TryAcquire", "if (leases.TryAcquire");
        // 2026-09-24 (host-integration 2.1): admission queues FIFO ≤120 s; the refusal code comes from the registry.
        yield return M("gh-target", "ExecuteRun", "ExecutionStatus.Failed, refusal,", "ExecutionStatus.Failed, SkillErrorCodes.TargetAiMoGHBusy,");
        yield return M("gh-target", "ExecuteRun", "fence, cancellationToken, out _", "fence, CancellationToken.None, out _");
        yield return M("gh-target", "ExecuteRun", "live.DocumentId != target.DocumentId || live.InstanceId != target.InstanceId", "false");
        yield return M("gh-target", "ExecuteRun", "cancellationToken.ThrowIfCancellationRequested();\n                        live = runner.CurrentTarget;", "live = runner.CurrentTarget;");
        yield return M("gh-target", "ExecuteRun", "cancellationToken.ThrowIfCancellationRequested();\n                ExecutionReport report", "ExecutionReport report");
        yield return M("gh-target", "ExecuteRun", "fence.CompleteProducer();", "if (!cancellationToken.IsCancellationRequested) fence.CompleteProducer();");
        yield return M("gh-target", "ExecuteRun", "if (fence.IsCompleted) leases.Release", "if (!fence.IsCompleted) leases.Release");
        yield return M("gh-target", "ExecuteRun", "else _ = fence.Completion.ContinueWith", "else if (false) _ = fence.Completion.ContinueWith");
        yield return M("gh-frozen", "PipeServer", "this.sessionScope = sessionScope;", "this.sessionScope = TargetScope.GhComponent;");
        yield return M("gh-frozen", "Execute", "runner, sessionTarget, sessionScope, request, cancellation.Token", "runner, sessionTarget, request.Scope, request, cancellation.Token");
        yield return M("documents", "CreateComponentlessSession", "GrasshopperTargetSelector.ResolveDocument(", "LocalSelector.ResolveDocument(");
        yield return M("documents", "CreateComponentlessSession", "selection.StatusCode, selection.Detail", "ControlPipeProtocol.StatusTargetDocumentNotFound, selection.Detail");
        yield return M("selector", "Resolve", "documentList, targetDocumentId, targetDocumentName", "documentList, targetDocumentName, targetDocumentId");
        yield return M("snapshot", "ResolveRunner_NoLock", "lock (SyncRoot) snapshot = registrations.ToArray();", "lock (SyncRoot) { snapshot = registrations.ToArray(); GetOpenDocuments_NoLock(); }");
        yield return M("snapshot", "ResolveRunner_NoLock", "if (!snapshot.SequenceEqual(registrations))", "if (false)");
        yield return M("snapshot", "ResolveRunner_NoLock", "List<GrasshopperDocumentCandidate> documents", "if (leases.IsHeld(default)) return null; List<GrasshopperDocumentCandidate> documents");
        yield return M("creation", "CreateComponentInDocument", "document.Objects.OfType<AiMoComponent>().ToList()", "Enumerable.Empty<AiMoComponent>().ToList()");
        yield return M("creation", "CreateComponentInDocument", "if (existing.Count == 1)", "if (false)");
        yield return M("creation", "TryCreate", "if (!ticket.TryStart())", "if (false)");
        yield return M("creation", "CreateComponent", "&& ticket.CancelBeforeStart()", "&& true");
        yield return M("creation", "CreateComponent", "Guid createdInstanceId = Guid.Empty;", "Guid createdInstanceId = Guid.Empty; FindOpenDocument(parsedDocumentId);");
        yield return M("snapshot", "CreateSessionCore", "!resolution.RegistrySnapshot.SequenceEqual(registrations)", "false");
        yield return M("solution", "TryRun", "if (!ticket.TryStart()) return;", "if (false) return;");
        yield return M("solution", "TryRun", "document.NewSolution(expireAllObjects: false);", "document.ScheduleSolution(1, _ => { });");
        yield return M("solution", "TryRun", "ticket.Complete();", "ticket.CancelBeforeStart();");
        yield return M("solution", "TryRun", "ticket.Complete();", "if (!run.IsCancellationRequested) ticket.Complete();");
        yield return M("solution", "SubmitSolution", "new ScheduledWorkTicket(terminationFence)", "new ScheduledWorkTicket(new RunTerminationFence())");
        yield return M("solution", "SubmitSolution", "if (ticket.CancelBeforeStart())", "if (false)");
        yield return M("solution", "SubmitSolution", "InvokeAsync(DetachWaiting, CancellationToken.None)", "InvokeAsync(DetachWaiting, run.Token)");
        yield return M("solution", "SubmitSolution", "queuedCancellation.Dispose()", "queuedCancellation.GetType()");
        yield return M("solution", "DetachWaiting", "RhinoApp.Idle -= idleHandler", "RhinoApp.Idle += idleHandler");
        yield return M("router-scope", "BuildExecutionRequest", "Scope = ScopeFor(request),", "Scope = request.Scope,");
        yield return M("router-scope", "BuildExecutionRequest", "Scope = ScopeFor(request),", "");
        yield return M("editor-scope", "ExecuteAsync", "Scope = executerMode == ExecuterMode.Grasshopper ? TargetScope.GhComponent : TargetScope.RhinoDocument,", "Scope = TargetScope.RhinoDocument,");
        yield return M("rhino-ui", "ExecuteTracked", "if (!cancellationToken.IsCancellationRequested) host.ClearAssembly();", "host.ClearAssembly();");
        yield return M("rhino-ui", "ExecuteTracked", "if (!cancellationToken.IsCancellationRequested) host.ClearAssembly();", "if (cancellationToken.IsCancellationRequested) host.ClearAssembly();");
        yield return M("rhino-ui", "ExecuteTracked", "faultCode = SkillErrorCodes.ExecutionCancelled;\n                    return;", "faultCode = SkillErrorCodes.ExecutionCancelled;");
    }

    static object[] M(string rule, string member, string before, string after) => [rule, member, before, after];

    static string Read(string rule) => File.ReadAllText(RepoLayout.Resolve(rule switch
    {
        "gh-boundary" or "gh-frozen" => "Grasshopper/Pipeline/PipeServer.cs",
        "rhino-boundary" => "Rhino/Pipeline/PipeServer.cs",
        "gh-target" or "documents" or "snapshot" or "creation" => "Grasshopper/Pipeline/SessionHost.cs",
        "selector" => "Contracts/Targeting/GrasshopperTargetSelector.cs",
        "solution" => "Grasshopper/Connector/ScriptRunner.cs",
        "router-scope" => "RouterCore/RouterExecutionService.cs",
        "editor-scope" => "Editor/CodeScripts/ScriptManager.cs",
        "rhino-ui" => "Rhino/Main/RhinoExecutor.cs",
        _ => throw new InvalidOperationException(rule),
    }));

    static void Check(string rule, string text)
    {
        var source = new Source(text);
        switch (rule)
        {
            case "gh-boundary":
            case "rhino-boundary":
                string register = rule == "gh-boundary" ? "SessionHost.Instance.RegisterCancellation" : "host.RegisterCancellation";
                Need(Compact(source.Member("ExecuteGuarded").Text) ==
                    $"=>HostExecutionBoundary.Execute(request,{register},Execute);", "ExecuteGuarded must delegate the entire execution to the shared boundary.");
                Region handle = source.Member("Handle");
                Need(Compact(handle.Text).Contains("ExecutionPipeProtocol.Report(ExecuteGuarded(message.Request))"), "The report path must call ExecuteGuarded.");
                Need(!Regex.IsMatch(handle.Text, @"(?<!\w)Execute\s*\(\s*message\.Request"), "Handle must not bypass the cancellation boundary.");
                break;
            case "gh-target":
                Region execute = source.Member("ExecuteRun");
                Region policy = source.Call("SessionTargetPolicy.TryNormalize", execute);
                Statement condition = source.Statements("if", execute).Single(x => x.Header.Contains("SessionTargetPolicy.TryNormalize"));
                Need(!condition.Header.Contains("runner") && source.Depth(execute, policy.Start) == 1,
                    "The frozen-target gate must run for componentless sessions too.");
                Need(Compact(condition.Body.Text).Contains("returnExecutionReport.Fault(request.RunId,ExecutionStatus.Failed,SkillErrorCodes.TargetChanged,mismatch);"), "A mismatch must return before acquiring a lease.");
                Need(Compact(execute.Text).Contains("SkillRunTargetInfotarget=sessionTarget;"), "The authoritative identity is the frozen session target.");
                int normalize = source.Find("request.Target = normalized;", execute);
                Region key = source.Call("LeaseKeyFor", execute);
                Region acquire = source.Call("leases.TryAcquire", execute);
                Need(policy.End < normalize && normalize < key.Start && key.End < acquire.Start, "Normalize before choosing or acquiring the lease key.");
                Need(Compact(key.Text) == "LeaseKeyFor(sessionScope,target)", "Lease scope comes from the session.");
                Need(source.Calls("LeaseKeyFor", execute).Count == 1, "No earlier lease-key path may bypass normalization.");
                Need(Compact(acquire.Text) == "leases.TryAcquire(key,request.RunId,request.DeadlineUtc,fence,cancellationToken,out_,outstringrefusal)",
                    "The lease must observe the same fence as the actual host work, and the queued wait must observe the run's cancellation.");
                Need(Compact(text).Contains("staticreadonlyTimeSpanLeaseQueueWait=TimeSpan.FromSeconds(120);")
                    && Compact(text).Contains("readonlyTargetLeaseRegistryleases=newTargetLeaseRegistry(null,LeaseQueueWait);"),
                    "GH document leases queue FIFO for at most 120 seconds (target-session, 2026-09-24).");
                Need(Compact(source.Call("runner.RunSkill", execute).Text) == "runner.RunSkill(request,cancellationToken,fence)",
                    "The code lane must not create a separate, unobserved fence.");
                Statement admission = source.Statements("if", execute).Single(x => x.Header.Contains("leases.TryAcquire"));
                Need(Compact(admission.Header) == "!" + Compact(acquire.Text)
                    && Compact(admission.Body.Text).StartsWith("{returnExecutionReport.Fault(request.RunId,ExecutionStatus.Failed,refusal,"),
                    "A refused admission (queue timeout → Busy, expired, host closing) must return the registry's code without entering the UI queue.");
                Statement admitted = source.StatementAt("try", source.SkipSpace(admission.Body.End));
                Region liveUi = source.Call("GhUiThread.Dispatcher.Invoke", execute);
                Region liveCallback = source.Lambda(liveUi);
                Need(admitted.Body.Contains(liveUi)
                    && admitted.Body.Contains(source.Call("runner.RunSkill", execute))
                    && admitted.Body.Contains(source.Call("Operations.GhOperations.Execute", execute)),
                    "Live UI validation and both execution lanes belong to the acquired lease's try/finally.");
                Need(Compact(liveCallback.Text) == "{cancellationToken.ThrowIfCancellationRequested();live=runner.CurrentTarget;}",
                    "Recheck cancellation inside the UI callback before reading the live component target.");
                Need(Regex.Matches(execute.Text, @"\brunner\.CurrentTarget\b").Count == 1,
                    "No live target read may wait for UI before lease admission.");
                Need(Compact(admitted.Body.Text).Contains("if(live.DocumentId!=target.DocumentId||live.InstanceId!=target.InstanceId)returnExecutionReport.Fault(request.RunId,ExecutionStatus.Failed,SkillErrorCodes.TargetChanged,"),
                    "Reject a component that moved or was removed after the session froze its target.");
                Region run = source.Call("runner.RunSkill", execute);
                Need(source.Calls("cancellationToken.ThrowIfCancellationRequested", admitted.Body)
                    .Any(x => x.Start > liveUi.End && x.End < run.Start && source.Depth(admitted.Body, x.Start) == 1),
                    "Recheck cancellation after the UI callback and before either lane executes.");
                Statement producer = source.StatementAt("finally", source.SkipSpace(admitted.Body.End));
                Need(source.Statements("finally", execute).Count == 1, "The acquired lease has one cleanup owner.");
                Need(Compact(producer.Body.Text) ==
                    "{fence.CompleteProducer();if(fence.IsCompleted)leases.Release(key,request.RunId);else_=fence.Completion.ContinueWith(_=>leases.Release(key,request.RunId),CancellationToken.None,System.Threading.Tasks.TaskContinuationOptions.ExecuteSynchronously,System.Threading.Tasks.TaskScheduler.Default);}",
                    "Always complete the producer, and release this run only after the real work fence completes.");
                Need(source.Calls("fence.CompleteProducer", execute).All(producer.Body.Contains)
                    && source.Calls("leases.Release", execute).All(producer.Body.Contains),
                    "No early completion or release may escape the owned finally.");
                break;
            case "gh-frozen":
                Need(Compact(source.Code).Contains("readonlyTargetScopesessionScope;"), "The captured session scope must be immutable.");
                Region constructor = source.Member("PipeServer", "TargetScope sessionScope");
                Need(Compact(constructor.Text).Contains("this.sessionScope=sessionScope;"), "Capture the constructor's scope.");
                Need(Compact(constructor.Text).Contains("this.sessionTarget=sessionTarget.WithGeneration(sessionTarget.TargetGeneration);"), "Freeze a copy of the session target.");
                Need(Compact(source.Call("SessionHost.Instance.ExecuteRun", source.Member("Execute")).Text)
                    == "SessionHost.Instance.ExecuteRun(runner,sessionTarget,sessionScope,request,cancellation.Token)", "Forward frozen scope and linked cancellation into the common GH admission path.");
                break;
            case "documents":
                Need(!source.HasMember("ResolveDocument"), "GH SessionHost must not restore its private document-selection algorithm.");
                Region componentless = source.Member("CreateComponentlessSession");
                source.Call("GrasshopperTargetSelector.ResolveDocument", componentless);
                Statement failure = source.Statements("if", componentless).Single(x => Compact(x.Header) == "selection.StatusCode!=ControlPipeProtocol.StatusReady");
                Need(Compact(failure.Body.Text).Contains("ControlPipeProtocol.BuildErrorResponse(selection.StatusCode,selection.Detail)"), "Keep the shared selector's precise code and candidate details.");
                break;
            case "selector":
                Region resolve = source.Member("Resolve");
                Need(Compact(source.Call("ResolveDocument", resolve).Text) == "ResolveDocument(documentList,targetDocumentId,targetDocumentName)", "Both lanes must use the same document selectors.");
                Region selection = source.Member("ResolveDocument");
                Need(!Regex.IsMatch(resolve.Text, @"Status(?:AmbiguousTargetDocumentName|MultipleAiMoGHRegistered)\b"), "Document ambiguity decisions belong only to ResolveDocument.");
                Need(selection.Text.Contains("StatusAmbiguousTargetDocumentName") && selection.Text.Contains("StatusMultipleAiMoGHRegistered"), "The shared document rule must retain both ambiguity outcomes.");
                break;
            case "snapshot":
                Region resolver = source.Member("ResolveRunner_NoLock");
                Region documents = source.Call("GetOpenDocuments_NoLock", resolver);
                List<Statement> locks = source.Statements("lock", resolver).Where(x => Compact(x.Header) == "SyncRoot").ToList();
                Need(locks.Any(x => x.Body.End < documents.Start && Compact(x.Body.Text).Contains("snapshot=registrations.ToArray()")), "Snapshot registrations before UI enumeration.");
                Statement recheck = locks.Single(x => x.Body.Start > documents.End);
                Need(Compact(recheck.Body.Text).Contains("if(!snapshot.SequenceEqual(registrations))snapshot=registrations.ToArray();"), "Revalidate additions and removals before using the snapshot.");
                Need(recheck.Body.Contains(source.Call("GrasshopperTargetSelector.Resolve", resolver)), "Resolve and publish the selection inside the revalidation lock.");
                foreach (Statement held in source.Statements("lock", source.All).Where(x => Compact(x.Header) == "SyncRoot"))
                    Need(!Regex.IsMatch(held.Body.Text, @"(?:Dispatcher\.Invoke(?:Async)?|GetOpenDocuments_NoLock|ResolveRunner(?:_NoLock)?|CurrentTarget)\s*(?:\(|;)"), "SyncRoot must never cover a UI dispatch or a helper that dispatches.");
                foreach (string name in new[] { "ResolveRunner", "ResolveRunner_NoLock" })
                    Need(!Regex.IsMatch(source.Member(name).Text, @"(?:leases\.|TryGetSkillRunBusyDetail\s*\()"), "Session resolution must not perform lease admission.");
                Region enumerate = source.Member("GetOpenDocuments_NoLock");
                Region enumerateUi = source.Lambda(source.Call("GhUiThread.Dispatcher.Invoke", enumerate));
                Need(enumerateUi.Text.Contains("Instances.DocumentServer"), "Enumerate GH documents on the UI thread.");
                Region createSession = source.Member("CreateSessionCore");
                Need(Compact(createSession.Text).Contains("!resolution.RegistrySnapshot.SequenceEqual(registrations)"),
                    "Revalidate the exact candidate set after freezing its live UI target.");
                break;
            case "creation":
                Region creation = source.Member("CreateComponent");
                Region tryCreate = source.Member("TryCreate");
                Need(creation.Contains(tryCreate), "The creation callback owns the pending ticket.");
                foreach (Region lookup in source.Calls("FindOpenDocument", creation))
                    Need(tryCreate.Contains(lookup), "Live document lookup must occur inside the UI callback.");
                Region creationUi = source.Lambda(source.Call("GhUiThread.Dispatcher.Invoke", creation));
                source.Call("TryCreate", creationUi);
                Region createActual = source.Call("CreateComponentInDocument", tryCreate);
                Statement startCreate = source.Statements("if", tryCreate).SingleOrDefault(x => Compact(x.Header) == "!ticket.TryStart()")
                    ?? throw new InvalidOperationException("Start the ticket before creating a component.");
                Need(startCreate.Body.End < createActual.Start && startCreate.Body.Text.Contains("return;"),
                    "A cancelled creation callback cannot mutate the document.");
                Need(Compact(creation.Text).Contains("&&ticket.CancelBeforeStart()")
                    && Compact(creation.Text).Contains("RhinoApp.Idle-=idle;"),
                    "Timeout must atomically disable queued creation and detach Idle.");
                Need(!Regex.IsMatch(creation.Text, @"\.ScheduleSolution\s*\("), "Creation cannot leave an independently scheduled solution behind.");
                Region createBoundary = source.Member("CreateComponentInDocument");
                Region liveControllers = source.Call("document.Objects.OfType<AiMoComponent>", createBoundary);
                Region emit = source.Call("Instances.ComponentServer.EmitObject", createBoundary);
                Statement reuse = source.Statements("if", createBoundary).SingleOrDefault(x => Compact(x.Header) == "existing.Count==1")
                    ?? throw new InvalidOperationException("Reuse a work controller inserted after the earlier snapshot.");
                Need(liveControllers.Start < reuse.Body.Start && reuse.Body.End < emit.Start
                    && Compact(reuse.Body.Text).Contains("createdInstanceId=existing[0].InstanceGuid;return;"),
                    "Check and reuse the actual canvas controller before emitting a new one.");
                break;
            case "solution":
                Region submit = source.Member("SubmitSolution");
                Need(!Regex.IsMatch(submit.Text, @"\.ScheduleSolution\s*\("), "GH must not independently schedule a solution after a cancelled callback.");
                Need(Compact(submit.Text).Contains("newScheduledWorkTicket(terminationFence)"), "The scheduled work belongs to the producer's termination fence.");
                Region tryRun = source.Member("TryRun");
                Need(submit.Contains(tryRun), "TryRun must be local to this scheduled ticket.");
                Region solve = source.Call("document.NewSolution", tryRun);
                Statement start = source.Statements("if", tryRun).SingleOrDefault(x => Compact(x.Header) == "!ticket.TryStart()")
                    ?? throw new InvalidOperationException("NewSolution must be gated by the same ticket's TryStart.");
                Need(Compact(start.Body.Text) == "return;" && start.Body.End < solve.Start, "A cancelled ticket must skip all solution work.");
                Statement owned = source.Statements("try", tryRun).Single(x => x.Body.Contains(solve));
                Need(start.Body.End < owned.Body.Start, "Acquire the ticket before entering its owned try/finally.");
                Statement cleanup = source.StatementAt("finally", source.SkipSpace(owned.Body.End));
                Region complete = source.Call("ticket.Complete", cleanup.Body);
                Statement returnTicket = source.Statements("finally", cleanup.Body).Single(x => x.Body.Contains(complete));
                Need(source.Depth(returnTicket.Body, complete.Start) == 1
                    && Compact(cleanup.Body.Text).Contains("try{detachSafetyNet?.Invoke();}finally{ticket.Complete();}"),
                    "Always return the ticket after the full synchronous solution, even if event cleanup fails.");
                Need(!source.Calls("ticket.Complete", tryRun).Any(x => x.Start < solve.Start), "No early ticket completion may release a live solution.");
                Region queued = source.Lambda(source.Call("run.Token.Register", submit));
                Statement cancel = source.Statements("if", queued).SingleOrDefault(x => Compact(x.Header) == "ticket.CancelBeforeStart()")
                    ?? throw new InvalidOperationException("Queued cancellation must atomically prevent the work from starting.");
                Need(Compact(cancel.Body.Text).Contains("uiDispatcher.InvokeAsync(DetachWaiting,CancellationToken.None)"), "Cancellation must enqueue Idle cleanup using an uncancelled token.");
                Region detach = source.Member("DetachWaiting");
                Need(Compact(detach.Text).Contains("RhinoApp.Idle-=idleHandler;"), "Detach the queued Idle subscription.");
                Region queue = source.Member("Queue");
                Need(Compact(queue.Text).Contains("RhinoApp.Idle+=idleHandler;"), "The owned callback is queued on Idle.");
                Need(Compact(source.Call("terminationFence.Completion.ContinueWith", submit).Text).Contains("queuedCancellation.Dispose()"), "Dispose the cancellation registration after the fence closes.");
                break;
            case "router-scope":
                Need(Compact(source.Member("BuildExecutionRequest").Text).Contains("Scope=ScopeFor(request),"), "Code execution must carry the same inferred scope as session creation.");
                Need(Compact(source.Member("ScopeFor").Text).Contains("request.Target.Kind==TargetKind.Grasshopper?TargetScope.GhComponent:TargetScope.RhinoDocument"), "Scope inference must distinguish GH code from Rhino code.");
                break;
            case "editor-scope":
                Region editor = source.Member("ExecuteAsync");
                int construction = source.Find("new ExecutionRequest", editor);
                Region initializer = source.Braced(source.Code.IndexOf('{', construction));
                Need(Compact(initializer.Text).Contains("Scope=executerMode==ExecuterMode.Grasshopper?TargetScope.GhComponent:TargetScope.RhinoDocument,"), "The editor must explicitly populate the execution scope for both hosts.");
                foreach (string id in new[] { "RhinoDocumentId", "DocumentId", "InstanceId" })
                    Need(Compact(initializer.Text).Contains($"{id}=target.{id},"), "Editor target IDs must come from the captured host target.");
                break;
            case "rhino-ui":
                Region tracked = source.Member("ExecuteTracked");
                List<Region> callbacks = source.Calls("Pipeline.RhinoUiThread.Dispatcher.Invoke", tracked).Select(source.Lambda).ToList();
                Region clear = callbacks.Single(x => x.Text.Contains("host.ClearAssembly("));
                Statement clearGate = source.Statements("if", clear).SingleOrDefault(x => Compact(x.Header) == "!cancellationToken.IsCancellationRequested")
                    ?? throw new InvalidOperationException("Check cancellation inside the UI clear callback.");
                Need(clearGate.Body.Contains(source.Call("host.ClearAssembly", clear)), "Only an uncancelled UI callback may clear the assembly.");
                Region code = callbacks.Single(x => x.Text.Contains("RhinoApp.ExecuteCommand("));
                Statement cancelled = source.Statements("if", code).SingleOrDefault(x => Compact(x.Header) == "cancellationToken.IsCancellationRequested")
                    ?? throw new InvalidOperationException("Check cancellation again inside the UI code callback.");
                Need(Compact(cancelled.Body.Text).Contains("faultCode=SkillErrorCodes.ExecutionCancelled;return;"), "The cancelled UI callback must return before touching the host.");
                Need(cancelled.Body.End < source.Call("host.PublishAssembly", code).Start
                    && cancelled.Body.End < source.Call("RhinoApp.ExecuteCommand", code).Start, "The UI cancellation gate must precede publication and command execution.");
                break;
            default: throw new InvalidOperationException(rule);
        }
    }

    static string Compact(string text) => Regex.Replace(text, @"\s+", "");
    static void Need(bool value, string message) { if (!value) throw new InvalidOperationException(message); }

    sealed record Region(string Text, int Start, int End)
    {
        public bool Contains(Region other) => Start <= other.Start && other.End <= End;
    }

    sealed record Statement(string Header, Region Body);

    sealed class Source
    {
        public string Code { get; }
        public Region All => Slice(0, Code.Length);
        public Source(string source) => Code = Mask(source);
        Region Slice(int start, int end) => new(Code[start..end], start, end);
        public int SkipSpace(int at) { while (at < Code.Length && char.IsWhiteSpace(Code[at])) at++; return at; }
        public int Find(string text, Region within)
        {
            int relative = within.Text.IndexOf(text, StringComparison.Ordinal);
            Need(relative >= 0, $"Expected '{text}' inside the selected member.");
            return within.Start + relative;
        }
        public Region Member(string name, string? parameter = null)
        {
            var found = new List<Region>();
            foreach (Match match in Regex.Matches(Code, @"\b" + Regex.Escape(name) + @"\s*\("))
            {
                int open = Code.IndexOf('(', match.Index), close = EndOf(open);
                if (parameter != null && !Code[open..close].Contains(parameter)) continue;
                int body = SkipSpace(close);
                // Constructor delegation precedes the body; ordinary call sites never have this suffix.
                if (body < Code.Length && Code[body] == ':') body = Code.IndexOf('{', body);
                if (body < 0 || body >= Code.Length) continue;
                if (Code[body] == '{') found.Add(Braced(body));
                else if (Code[body..].StartsWith("=>", StringComparison.Ordinal)) found.Add(Slice(body, EndStatement(body)));
            }
            // PipeServer has a convenience constructor; select the one that captures sessionScope.
            if (name == "PipeServer" && parameter == null)
                found = found.Where(x => x.Text.Contains("this.sessionScope")).ToList();
            Need(found.Count == 1, $"Expected exactly one declaration of {name}, found {found.Count}.");
            return found[0];
        }
        public bool HasMember(string name)
        {
            try { Member(name); return true; }
            catch (InvalidOperationException) { return Regex.IsMatch(Code, @"\b(?:GH_Document|GrasshopperTargetSelection)\s+" + name + @"\s*\("); }
        }
        public List<Region> Calls(string name, Region within) => Regex.Matches(within.Text, @"(?<![\w.])" + Regex.Escape(name) + @"\s*\(")
            .Select(m => { int start = within.Start + m.Index; return Slice(start, EndOf(Code.IndexOf('(', start))); }).ToList();
        public Region Call(string name, Region within)
        {
            List<Region> found = Calls(name, within);
            Need(found.Count == 1, $"Expected one {name} call in its owning region, found {found.Count}.");
            return found[0];
        }
        public Region Lambda(Region call)
        {
            int arrow = Find("=>", call), open = SkipSpace(arrow + 2);
            Need(Code[open] == '{', "Expected a block lambda at the UI/cancellation boundary.");
            Region body = Braced(open);
            Need(call.Contains(body), "The callback must belong to this invocation.");
            return body;
        }
        public Region Braced(int open) { Need(open >= 0 && Code[open] == '{', "Expected a braced body."); return Slice(open, EndOf(open)); }
        public List<Statement> Statements(string keyword, Region within) => Regex.Matches(within.Text, @"\b" + keyword + @"\b")
            .Select(m => StatementAt(keyword, within.Start + m.Index)).ToList();
        public Statement StatementAt(string keyword, int start)
        {
            Need(Code[start..].StartsWith(keyword, StringComparison.Ordinal), $"Expected {keyword} after its preceding block.");
            int next = SkipSpace(start + keyword.Length);
            string header = "";
            if (keyword is "if" or "lock")
            {
                Need(Code[next] == '(', "Expected a statement condition.");
                int end = EndOf(next);
                header = Code[(next + 1)..(end - 1)];
                next = SkipSpace(end);
            }
            return new Statement(header, Code[next] == '{' ? Braced(next) : Slice(next, EndStatement(next)));
        }
        public int Depth(Region region, int position) => Code[region.Start..position].Count(x => x == '{') - Code[region.Start..position].Count(x => x == '}');
        int EndStatement(int start)
        {
            for (int at = start; at < Code.Length; at++)
            {
                if (Code[at] is '(' or '{' or '[') at = EndOf(at) - 1;
                else if (Code[at] == ';') return at + 1;
            }
            throw new InvalidOperationException("Unterminated statement.");
        }
        int EndOf(int open)
        {
            char close = Code[open] switch { '(' => ')', '{' => '}', '[' => ']', _ => throw new InvalidOperationException("Expected an opening delimiter.") };
            int depth = 1;
            for (int at = open + 1; at < Code.Length; at++)
            {
                if (Code[at] == Code[open]) depth++;
                else if (Code[at] == close && --depth == 0) return at + 1;
            }
            throw new InvalidOperationException("Unbalanced source delimiters.");
        }
        static string Mask(string source)
        {
            char[] masked = source.ToCharArray();
            for (int at = 0; at < source.Length; at++)
            {
                int start = at, end;
                if (source.AsSpan(at).StartsWith("//", StringComparison.Ordinal))
                    end = source.IndexOf('\n', at) is int line && line >= 0 ? line : source.Length;
                else if (source.AsSpan(at).StartsWith("/*", StringComparison.Ordinal))
                    end = source.IndexOf("*/", at + 2, StringComparison.Ordinal) is int block && block >= 0 ? block + 2 : source.Length;
                else if (source[at] is '"' or '\'')
                {
                    char quote = source[at];
                    bool verbatim = quote == '"' && at > 0 && source[at - 1] == '@';
                    int width = 1;
                    if (quote == '"') while (at + width < source.Length && source[at + width] == '"') width++;
                    if (width >= 3)
                    {
                        int finish = source.IndexOf(new string('"', width), at + width, StringComparison.Ordinal);
                        end = finish < 0 ? source.Length : finish + width;
                    }
                    else
                    {
                        end = at + 1;
                        while (end < source.Length)
                        {
                            if (!verbatim && source[end] == '\\') { end += 2; continue; }
                            if (source[end++] != quote) continue;
                            if (verbatim && end < source.Length && source[end] == quote) { end++; continue; }
                            break;
                        }
                    }
                }
                else continue;
                for (int i = start; i < Math.Min(end, masked.Length); i++) if (masked[i] is not '\r' and not '\n') masked[i] = ' ';
                at = end - 1;
            }
            return new string(masked);
        }
    }
}
