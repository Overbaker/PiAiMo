// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 相关逻辑（ShareSaveResult）
// 评价: 结构简洁
// 建议: 可补充枚举说明与使用场景

namespace AiMo.Editor.Windows.SaveCode
{
    class ShareSaveResult
    {
        public bool OK { get; set; } = false;
        public string Description { get; set; }
        public string Author { get; set; }
        public string CodeName { get; set; }
        public string SavePath { get; set; }
        public string ShareKey { get; set; } = "";

        readonly int m_InitAuthorDescriptionHash = 0;
        public bool ChangedAuthorAndDescription => HashStrings(Author, Description) != m_InitAuthorDescriptionHash;
        public ShareSaveResult(string savePath, string author, string description, string codeName, string shareKey)
        {
            SavePath = savePath;
            Author = author;
            Description = description;
            CodeName = codeName.Trim();
            ShareKey = shareKey;
            m_InitAuthorDescriptionHash = HashStrings(Author, Description);
        }

        int HashStrings(string author, string description)
        {
            return (author + description).GetHashCode();
        }

    }
}
