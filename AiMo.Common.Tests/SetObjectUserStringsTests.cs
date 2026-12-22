// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests;

public class SetObjectUserStringsTests
{
    static JObject Edit(string key = "IFC.Class", string value = "IfcColumn") => new()
    {
        ["Id"] = Guid.NewGuid().ToString(), ["Set"] = new JObject { [key] = value }, ["Delete"] = new JArray(),
    };

    [Theory]
    [InlineData("Private.Client", "secret")]
    [InlineData("IFC.Class", "")]
    [InlineData("IFC.Class\n", "IfcColumn")]
    public void InvalidEntryRejectsTheWholeBatchBeforeHandler(string key, string value)
    {
        bool invoked = false;
        var catalog = new OperationCatalog<object>();
        catalog.Register<SetObjectUserStringsParameters, SetObjectUserStringsResult>("set_object_user_strings", "1.0.0",
            TargetScopeSelector.RhinoDocument, OperationMutability.Mutating, (_, _) => { invoked = true; return new(); });
        Assert.ThrowsAny<Exception>(() => catalog.Prepare("set_object_user_strings", "1.0.0", new JObject { ["Items"] = new JArray(Edit(), Edit(key, value)) }).Invoke(new object()));
        Assert.False(invoked);
    }

    [Fact]
    public void BindingAllowsSetAndClearButRejectsDuplicatesAndOverlap()
    {
        var edit = Edit(); edit["Delete"] = new JArray("IFC.Name");
        var parameters = OperationBinding.Bind<SetObjectUserStringsParameters>(new JObject { ["Items"] = new JArray(edit) });
        Assert.Equal("IFC.Name", parameters.Items[0].Delete.Single());
        Assert.ThrowsAny<Exception>(() => OperationBinding.Bind<SetObjectUserStringsParameters>(new JObject { ["Items"] = new JArray(edit, edit.DeepClone()) }));
        edit["Delete"] = new JArray("IFC.Class");
        Assert.ThrowsAny<Exception>(() => OperationBinding.Bind<SetObjectUserStringsParameters>(new JObject { ["Items"] = new JArray(edit) }));
    }
    [Fact]
    public void ExpectedPreviousDistinguishesMissingAndChangedValuesAndValidatesKeys()
    {
        var edit = Edit(); edit["ExpectedPrevious"] = new JObject { ["IFC.Name"] = "old" }; edit["ExpectedAbsent"] = new JArray("IFC.Class");
        var parameters = OperationBinding.Bind<SetObjectUserStringsParameters>(new JObject { ["Items"] = new JArray(edit) });
        Assert.True(parameters.Items[0].MatchesPrevious(key => key == "IFC.Name" ? "old" : null));
        Assert.False(parameters.Items[0].MatchesPrevious(key => key == "IFC.Name" ? "human edit" : null));
        var schema = JObject.Parse(OperationSchema.Generate(typeof(ObjectUserStringsEdit)));
        Assert.DoesNotContain("MatchAllTags", schema["required"]!.Values<string>());
        Assert.Equal("string", (string?)schema["properties"]!["ExpectedPrevious"]!["additionalProperties"]!["type"]);
        parameters.Items[0].MatchAllTags = true;
        Assert.False(parameters.Items[0].MatchesPrevious(key => key == "IFC.Class" ? null : "old", new[] { "IFC.Name", "Pset_New.Value" }));
        Assert.True(parameters.Items[0].MatchesPrevious(key => key == "IFC.Class" ? null : "old", new[] { "IFC.Name", "Unrelated" }));
        edit["ExpectedPrevious"] = new JObject { ["Private.Secret"] = "value" };
        Assert.ThrowsAny<Exception>(() => OperationBinding.Bind<SetObjectUserStringsParameters>(new JObject { ["Items"] = new JArray(edit) }));
        edit["ExpectedPrevious"] = new JObject { ["IFC.Name"] = "old" };
        edit["Id"] = Guid.Empty.ToString();
        Assert.ThrowsAny<Exception>(() => OperationBinding.Bind<SetObjectUserStringsParameters>(new JObject { ["Items"] = new JArray(Edit(), edit) }));
    }
}
