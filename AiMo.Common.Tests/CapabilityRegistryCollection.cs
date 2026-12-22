using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// Tests that register providers in the process-wide <c>CapabilityRegistry</c> run one at a time, so a
    /// deliberately failing provider in one class never surfaces in another class's <c>DescribeAll()</c>.
    /// </summary>
    [CollectionDefinition(Name, DisableParallelization = true)]
    public sealed class CapabilityRegistryCollection
    {
        public const string Name = "CapabilityRegistry";
    }
}
