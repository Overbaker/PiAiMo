// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Grasshopper.Kernel;
using System;
using System.Drawing;

namespace AiMo.Grasshopper
{
    public class AiMoAssemblyInfo : GH_AssemblyInfo
    {
        public override string Name => "AiMo.Grasshopper";

        //Return a 24x24 pixel bitmap to represent this GHA library.
        public override Bitmap Icon => null;

        //Return a short string describing the purpose of this GHA library.
        public override string Description => "";

        public override Guid Id => new Guid("a687fbad-5d47-4a4c-ac05-44cec740d11f");

        //Return a string identifying you or your company.
        public override string AuthorName => "";

        //Return a string representing your preferred contact details.
        public override string AuthorContact => "";
    }
}