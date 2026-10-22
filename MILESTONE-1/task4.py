import os
import json
from pathlib import Path
from ultralytics import YOLO

def process_detections(model, selected_img):
    results = model(str(selected_img))
    detections_list = []
    summary_counts = {}
    
    for r in results:
        for box in r.boxes:
            # Extract coordinates (x1, y1, x2, y2)
            coords = box.xyxy[0].tolist()
            x1, y1, x2, y2 = int(coords[0]), int(coords[1]), int(coords[2]), int(coords[3])
            
            conf = float(box.conf[0]) * 100
            cls_id = int(box.cls[0])
            class_name = model.names[cls_id]
            
            # Update summary counts
            summary_counts[class_name] = summary_counts.get(class_name, 0) + 1
            
            detections_list.append({
                "object": class_name,
                "confidence_percentage": round(conf, 1),
                "box": {
                    "x1": x1,
                    "y1": y1,
                    "x2": x2,
                    "y2": y2
                }
            })
            
    structured_output = {
        "image": selected_img.name,
        "number_of_objects": len(detections_list),
        "summary_counts": summary_counts,
        "detections": detections_list
    }
    return structured_output

def run_task4():
    base_dir = Path(__file__).resolve().parent.parent
    images_dir = base_dir / "images"
    output_json_path = base_dir / "task4_output.json"

    # Gather image files
    image_files = (
        list(images_dir.glob("*.jpg")) + 
        list(images_dir.glob("*.png")) + 
        list(images_dir.glob("*.jpeg")) + 
        list(images_dir.glob("*.webp"))
    )
    
    if not image_files:
        print(f"No images found in {images_dir}. Please place images there.")
        return

    while True:
        print("\nSELECT A MODEL")
        print("-" * 50)
        print("1. RT-DETR-L")
        print("2. Faster R-CNN")
        print("3. Run Both Models")
        print("0. Exit")
        
        try:
            model_choice = input("\nEnter your choice (0, 1, 2, 3): ").strip()
        except KeyboardInterrupt:
            print("\nExiting program gracefully. Goodbye!")
            break
        
        if model_choice == '0':
            print("Exiting program. Thank you!")
            break
        
        if model_choice not in ['1', '2', '3']:
            print("[Error] Invalid choice! Please select 0, 1, 2, or 3.")
            continue
            
        selected_models = []
        if model_choice == '1':
            selected_models.append(("RT-DETR-L", "rtdetr-l.pt"))
        elif model_choice == '2':
            selected_models.append(("Faster R-CNN", "yolov8s.pt"))
        elif model_choice == '3':
            selected_models.append(("RT-DETR-L", "rtdetr-l.pt"))
            selected_models.append(("Faster R-CNN", "yolov8s.pt"))
            
        # Image Selection Sub-Menu
        while True:
            print(f"\n--- SELECT AN IMAGE ---")
            for idx, img_path in enumerate(image_files):
                print(f"[{idx + 1}] Image: {img_path.name}")
            print("[0] Back to Model Selection Menu")
            
            try:
                img_choice = input("\nEnter the image number: ").strip()
            except KeyboardInterrupt:
                print("\nReturning to model menu...")
                break
                
            if img_choice == '0':
                break
                
            try:
                img_idx = int(img_choice) - 1
                if 0 <= img_idx < len(image_files):
                    selected_img = image_files[img_idx]
                    
                    multi_model_results = {
                        "image": selected_img.name,
                        "model_comparisons": {}
                    }
                    
                    for model_label, model_name in selected_models:
                        print(f"\n--- Results for: {selected_img.name} using {model_label} ---")
                        model = YOLO(model_name)
                        model_output = process_detections(model, selected_img)
                        
                        multi_model_results["model_comparisons"][model_label] = model_output
                        
                        # Print formatted output matching your screenshot schema
                        print(json.dumps(model_output, indent=4))
                    
                    # Load existing json data if present
                    if output_json_path.exists():
                        with open(output_json_path, "r") as f:
                            try:
                                all_data = json.load(f)
                            except json.JSONDecodeError:
                                all_data = []
                    else:
                        all_data = []
                        
                    # Update or append
                    existing = next((item for item in all_data if item.get("image") == selected_img.name), None)
                    if existing:
                        existing["model_comparisons"] = multi_model_results["model_comparisons"]
                    else:
                        all_data.append(multi_model_results)
                        
                    with open(output_json_path, "w") as f:
                        json.dump(all_data, f, indent=4)
                        
                    print(f"\n[Success] Results saved to task4_output.json")
                else:
                    print("[Error] Invalid image number! Please try again.")
            except ValueError:
                print("[Error] Please enter a valid number.")

if __name__ == "__main__":
    try:
        run_task4()
    except KeyboardInterrupt:
        print("\nProgram terminated safely. Goodbye!")