// 文件概述: Link 关联管理窗体的 Designer 代码（自动生成）。
// 评价: UI 布局清晰。
// 建议: 若需修改布局，请在设计器中完成以避免覆盖。
namespace AiMo.Rhino.ScriptInstance.LinkSelect
{
    partial class LinkedSelectForm
    {
        /// <summary>
        /// Required designer variable.
        /// </summary>
        private System.ComponentModel.IContainer components = null;

        /// <summary>
        /// Clean up any resources being used.
        /// </summary>
        /// <param name="disposing">true if managed resources should be disposed; otherwise, false.</param>
        protected override void Dispose(bool disposing)
        {
            if (disposing && (components != null))
            {
                components.Dispose();
            }
            base.Dispose(disposing);
        }

        #region Windows Form Designer generated code

        /// <summary>
        /// Required method for Designer support - do not modify
        /// the contents of this method with the code editor.
        /// </summary>
        private void InitializeComponent()
        {
            this.ItemListBox = new System.Windows.Forms.ListBox();
            this.SelectButton = new System.Windows.Forms.Button();
            this.UnselectButton = new System.Windows.Forms.Button();
            this.UpdateCheckBox = new System.Windows.Forms.CheckBox();
            this.SuspendLayout();
            // 
            // ItemListBox
            // 
            this.ItemListBox.Anchor = ((System.Windows.Forms.AnchorStyles)((((System.Windows.Forms.AnchorStyles.Top | System.Windows.Forms.AnchorStyles.Bottom) 
            | System.Windows.Forms.AnchorStyles.Left) 
            | System.Windows.Forms.AnchorStyles.Right)));
            this.ItemListBox.BackColor = System.Drawing.Color.FromArgb(((int)(((byte)(30)))), ((int)(((byte)(30)))), ((int)(((byte)(30)))));
            this.ItemListBox.BorderStyle = System.Windows.Forms.BorderStyle.None;
            this.ItemListBox.Font = new System.Drawing.Font("等线", 12F);
            this.ItemListBox.ForeColor = System.Drawing.SystemColors.Window;
            this.ItemListBox.FormattingEnabled = true;
            this.ItemListBox.ItemHeight = 41;
            this.ItemListBox.Location = new System.Drawing.Point(13, 12);
            this.ItemListBox.Name = "ItemListBox";
            this.ItemListBox.Size = new System.Drawing.Size(794, 574);
            this.ItemListBox.TabIndex = 0;
            // 
            // SelectButton
            // 
            this.SelectButton.Anchor = ((System.Windows.Forms.AnchorStyles)((System.Windows.Forms.AnchorStyles.Bottom | System.Windows.Forms.AnchorStyles.Left)));
            this.SelectButton.BackColor = System.Drawing.Color.FromArgb(((int)(((byte)(30)))), ((int)(((byte)(30)))), ((int)(((byte)(30)))));
            this.SelectButton.FlatStyle = System.Windows.Forms.FlatStyle.Flat;
            this.SelectButton.Font = new System.Drawing.Font("等线", 12F);
            this.SelectButton.ForeColor = System.Drawing.Color.WhiteSmoke;
            this.SelectButton.Location = new System.Drawing.Point(13, 661);
            this.SelectButton.Name = "SelectButton";
            this.SelectButton.Size = new System.Drawing.Size(370, 68);
            this.SelectButton.TabIndex = 1;
            this.SelectButton.Text = "建立关联";
            this.SelectButton.UseVisualStyleBackColor = false;
            this.SelectButton.Click += new System.EventHandler(this.SelectButton_Click);
            // 
            // UnselectButton
            // 
            this.UnselectButton.Anchor = ((System.Windows.Forms.AnchorStyles)((System.Windows.Forms.AnchorStyles.Bottom | System.Windows.Forms.AnchorStyles.Right)));
            this.UnselectButton.BackColor = System.Drawing.Color.FromArgb(((int)(((byte)(30)))), ((int)(((byte)(30)))), ((int)(((byte)(30)))));
            this.UnselectButton.FlatStyle = System.Windows.Forms.FlatStyle.Flat;
            this.UnselectButton.Font = new System.Drawing.Font("等线", 12F);
            this.UnselectButton.ForeColor = System.Drawing.Color.WhiteSmoke;
            this.UnselectButton.Location = new System.Drawing.Point(437, 661);
            this.UnselectButton.Name = "UnselectButton";
            this.UnselectButton.Size = new System.Drawing.Size(370, 68);
            this.UnselectButton.TabIndex = 1;
            this.UnselectButton.Text = "清除关联";
            this.UnselectButton.UseVisualStyleBackColor = false;
            this.UnselectButton.Click += new System.EventHandler(this.UnselectButton_Click);
            // 
            // UpdateCheckBox
            // 
            this.UpdateCheckBox.Anchor = ((System.Windows.Forms.AnchorStyles)((System.Windows.Forms.AnchorStyles.Bottom | System.Windows.Forms.AnchorStyles.Left)));
            this.UpdateCheckBox.AutoSize = true;
            this.UpdateCheckBox.Checked = true;
            this.UpdateCheckBox.CheckState = System.Windows.Forms.CheckState.Checked;
            this.UpdateCheckBox.Font = new System.Drawing.Font("等线", 12F);
            this.UpdateCheckBox.Location = new System.Drawing.Point(13, 602);
            this.UpdateCheckBox.Name = "UpdateCheckBox";
            this.UpdateCheckBox.Size = new System.Drawing.Size(456, 45);
            this.UpdateCheckBox.TabIndex = 2;
            this.UpdateCheckBox.Text = "关联更新自动执行代码";
            this.UpdateCheckBox.UseVisualStyleBackColor = true;
            this.UpdateCheckBox.CheckedChanged += new System.EventHandler(this.UpdateCheckBox_CheckedChanged);
            // 
            // LinkedSelectForm
            // 
            this.AutoScaleDimensions = new System.Drawing.SizeF(16F, 31F);
            this.AutoScaleMode = System.Windows.Forms.AutoScaleMode.Font;
            this.BackColor = System.Drawing.Color.FromArgb(((int)(((byte)(50)))), ((int)(((byte)(50)))), ((int)(((byte)(50)))));
            this.ClientSize = new System.Drawing.Size(819, 741);
            this.Controls.Add(this.UpdateCheckBox);
            this.Controls.Add(this.UnselectButton);
            this.Controls.Add(this.SelectButton);
            this.Controls.Add(this.ItemListBox);
            this.Font = new System.Drawing.Font("等线", 9F, System.Drawing.FontStyle.Regular, System.Drawing.GraphicsUnit.Point, ((byte)(134)));
            this.ForeColor = System.Drawing.Color.White;
            this.MinimumSize = new System.Drawing.Size(851, 829);
            this.Name = "LinkedSelectForm";
            this.Text = "Link 关联管理";
            this.ResumeLayout(false);
            this.PerformLayout();

        }

        #endregion

        private System.Windows.Forms.ListBox ItemListBox;
        private System.Windows.Forms.Button SelectButton;
        private System.Windows.Forms.Button UnselectButton;
        private System.Windows.Forms.CheckBox UpdateCheckBox;
    }
}



