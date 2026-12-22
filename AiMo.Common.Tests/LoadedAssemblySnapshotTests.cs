// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Reflection;
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Runtime.Loader;
using AiMo.Common.Hosting;

public class LoadedAssemblySnapshotTests
{
    [Fact]
    public void KeepsExactVersionsAndMarksTruncationOrMissingIdentity()
    {
        var a = new AssemblyName("PluginA, Version=1.0.0.0");
        var b = new AssemblyName("PluginB, Version=2.0.0.0");
        var snapshot = LoadedAssemblySnapshot.Capture(new[] { b, a, a });
        Assert.True(snapshot.Complete);
        Assert.Equal(new[] { "PluginA", "PluginB" }, snapshot.Assemblies.Select(value => value.Name));
        Assert.Equal("2.0.0.0", snapshot.Assemblies[1].Version);
        Assert.False(LoadedAssemblySnapshot.Capture(new[] { a, b }, 1).Complete);
        Assert.False(LoadedAssemblySnapshot.Capture(new[] { a, new AssemblyName("Unknown") }).Complete);
        Assert.Throws<ArgumentOutOfRangeException>(() => LoadedAssemblySnapshot.Capture(new[] { a }, 0));
    }

    [Fact]
    public void P42_RebuiltAssembliesWithEqualVersionsRetainDifferentModuleIdentities()
    {
        byte[] Build(Guid mvid)
        {
            var metadata = new MetadataBuilder();
            metadata.AddModule(0, metadata.GetOrAddString("Plugin.dll"), metadata.GetOrAddGuid(mvid), default, default);
            metadata.AddAssembly(metadata.GetOrAddString("Plugin"), new Version(1, 0, 0, 0), default, default, default, default);
            metadata.AddTypeDefinition(TypeAttributes.NotPublic, default, metadata.GetOrAddString("<Module>"), default,
                MetadataTokens.FieldDefinitionHandle(1), MetadataTokens.MethodDefinitionHandle(1));
            var pe = new ManagedPEBuilder(new PEHeaderBuilder(imageCharacteristics: Characteristics.ExecutableImage | Characteristics.Dll),
                new MetadataRootBuilder(metadata), new BlobBuilder(), flags: CorFlags.ILOnly);
            var bytes = new BlobBuilder(); pe.Serialize(bytes); return bytes.ToArray();
        }
        var firstContext = new AssemblyLoadContext("first", true);
        var secondContext = new AssemblyLoadContext("second", true);
        try
        {
            using var firstBytes = new MemoryStream(Build(Guid.NewGuid()));
            using var secondBytes = new MemoryStream(Build(Guid.NewGuid()));
            var first = firstContext.LoadFromStream(firstBytes);
            var second = secondContext.LoadFromStream(secondBytes);
            var snapshot = LoadedAssemblySnapshot.Capture(new[] { first, second });
            Assert.True(snapshot.Complete);
            Assert.Equal(2, snapshot.Assemblies.Length);
            Assert.False(LoadedAssemblySnapshot.Capture(new[] { first, second }, 1).Complete);
            Assert.Single(LoadedAssemblySnapshot.Capture(new[] { first, second }, 1).Assemblies);
            Assert.Equal(snapshot.Assemblies[0].Name, snapshot.Assemblies[1].Name);
            Assert.Equal(snapshot.Assemblies[0].Version, snapshot.Assemblies[1].Version);
            Assert.NotEqual(snapshot.Assemblies[0].ModuleVersionId, snapshot.Assemblies[1].ModuleVersionId);
            Assert.All(snapshot.Assemblies, identity => Assert.NotEqual(Guid.Empty, Guid.Parse(identity.ModuleVersionId!)));
            Assert.Equal(first.ManifestModule.ModuleVersionId.ToString("D"), LoadedAssemblySnapshot.Capture(new[] { first }).Assemblies[0].ModuleVersionId);
        }
        finally { firstContext.Unload(); secondContext.Unload(); }
    }

    [Fact]
    public void IdentityCaptureBoundsAt2048AndLegacyOutputHasNoMvid()
    {
        var names = Enumerable.Range(0, 2049).Select(index => new AssemblyName("Plugin" + index + ", Version=1.0.0.0"));
        var snapshot = LoadedAssemblySnapshot.Capture(names);
        Assert.False(snapshot.Complete);
        Assert.Equal(2048, snapshot.Assemblies.Length);
        Assert.All(snapshot.Assemblies, identity => Assert.Null(identity.ModuleVersionId));
        var current = LoadedAssemblySnapshot.Capture(new[] { typeof(LoadedAssemblySnapshot).Assembly }, 1);
        Assert.True(current.Complete);
        Assert.Throws<ArgumentOutOfRangeException>(() => LoadedAssemblySnapshot.Capture(new[] { typeof(LoadedAssemblySnapshot).Assembly }, 2049));
    }
    private sealed class UnreadableAssembly : Assembly
    {
        public override bool IsDynamic => false;
        public override AssemblyName GetName() => throw new InvalidOperationException("metadata unavailable");
        public override AssemblyName GetName(bool copiedName) => throw new InvalidOperationException("metadata unavailable");
    }

    [Fact]
    public void UnreadableAssemblyMarksImplementationCapturePartial()
    {
        var snapshot = LoadedAssemblySnapshot.Capture(new[] { typeof(LoadedAssemblySnapshot).Assembly, new UnreadableAssembly() });
        Assert.False(snapshot.Complete);
        Assert.Single(snapshot.Assemblies);
        Assert.NotNull(snapshot.Assemblies[0].ModuleVersionId);
    }
    [Fact]
    public void DynamicAssembliesAreNotImplementationEvidence()
    {
        var generatedAssembly = AssemblyBuilder.DefineDynamicAssembly(new AssemblyName("DynamicPlugin, Version=1.0.0.0"), AssemblyBuilderAccess.Run);
        generatedAssembly.DefineDynamicModule("DynamicPlugin");
        var snapshot = LoadedAssemblySnapshot.Capture(new Assembly[] { typeof(LoadedAssemblySnapshot).Assembly, generatedAssembly });
        Assert.True(snapshot.Complete);
        Assert.Single(snapshot.Assemblies);
    }
}
