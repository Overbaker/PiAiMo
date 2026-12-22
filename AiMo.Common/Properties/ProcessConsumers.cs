// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NET8_0_OR_GREATER
using System.Runtime.CompilerServices;

// Process control is an implementation detail, not part of the shared Rhino/GH SDK surface.
[assembly: InternalsVisibleTo("AiMo.Launcher")]
[assembly: InternalsVisibleTo("AiMo.Router")]
[assembly: InternalsVisibleTo("AiMo.Router.Tests")]
#endif
