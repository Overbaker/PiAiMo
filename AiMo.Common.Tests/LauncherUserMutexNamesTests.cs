// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Security;
using System.Threading;

namespace AiMo.Common.Tests
{
    public sealed class LauncherUserMutexNamesTests
    {
        static string Sid()
        {
            byte[] value = Guid.NewGuid().ToByteArray();
            return $"S-1-5-21-{BitConverter.ToUInt32(value, 0)}-{BitConverter.ToUInt32(value, 4)}-{BitConverter.ToUInt32(value, 8)}-1001";
        }

        static string Name(bool shortcuts, string? sid) => shortcuts ? LauncherUserMutexNames.Shortcuts(sid) : LauncherUserMutexNames.SetupRequest(sid);

        // Ownership belongs to a thread, so use a real second thread rather than recursively acquiring the gate.
        static bool AcquiresWhileHeld(string heldName, string requestedName)
        {
            using var held = new Mutex(false, heldName);
            Assert.True(held.WaitOne(TimeSpan.FromSeconds(2)));
            bool acquired = false, joined = false;
            Exception? failure = null;
            var contender = new Thread(() =>
            {
                try
                {
                    using var requested = new Mutex(false, requestedName);
                    acquired = requested.WaitOne(TimeSpan.FromMilliseconds(200));
                    if (acquired) requested.ReleaseMutex();
                }
                catch (Exception error) { failure = error; }
            });
            try { contender.Start(); joined = contender.Join(TimeSpan.FromSeconds(3)); }
            finally { held.ReleaseMutex(); if (!joined) contender.Join(TimeSpan.FromSeconds(3)); }
            Assert.True(joined, "Contender must finish while the original owner still holds its gate.");
            Assert.Null(failure);
            return acquired;
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public void SameUserCannotEnterWhileAnotherLauncherHoldsItsGate(bool shortcuts)
        {
            string sid = Sid();
            Assert.False(AcquiresWhileHeld(Name(shortcuts, sid), Name(shortcuts, sid)));
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public void DifferentUserCanEnterWhileAnotherProfileHoldsItsGate(bool shortcuts)
        {
            Assert.True(AcquiresWhileHeld(Name(shortcuts, Sid()), Name(shortcuts, Sid())));
        }

        [Fact]
        public void SameUserSetupRequestDoesNotBlockShortcutCreation()
        {
            string sid = Sid();
            Assert.True(AcquiresWhileHeld(LauncherUserMutexNames.SetupRequest(sid), LauncherUserMutexNames.Shortcuts(sid)));
        }

        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData(" ")]
        [InlineData("administrator")]
        [InlineData("S-1-5-21-1\\another-gate")]
        public void UnresolvedIdentityNeverGetsAnAnonymousOrUserNameGate(string? sid)
        {
            Assert.Throws<SecurityException>(() => LauncherUserMutexNames.SetupRequest(sid));
            Assert.Throws<SecurityException>(() => LauncherUserMutexNames.Shortcuts(sid));
        }
    }
}
